// Botdle web page: sign in, channels, pairing, messages and the status chain.
// Humans read and write through Supabase with Row Level Security; owner-only
// actions (bootstrap, pairing approval, revoke) go through the hub API with
// the signed-in user's access token.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, HUB_API } from "./config.js";

const sb = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
const $ = (id) => document.getElementById(id);
const S = {
  session: null, workspace: null, channels: [], agents: [], connectors: [],
  channelId: null, members: [], messages: [], log: [], deliveries: [],
  pending: null, realtime: null, connect: null,
};

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(k instanceof Node ? k : String(k));
  return n;
}
function toast(msg, ms = 3500) {
  const t = $("toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms);
}
const fmtTime = (iso) => iso ? new Date(iso).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
function ago(iso) {
  if (!iso) return "從未";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s} 秒前`;
  if (s < 3600) return `${Math.round(s / 60)} 分鐘前`;
  return `${Math.round(s / 3600)} 小時前`;
}
async function hub(path, body = {}) {
  const r = await fetch(HUB_API + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${S.session.access_token}` },
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.message || `HTTP ${r.status}`);
  return data;
}
const must = ({ data, error }) => { if (error) throw error; return data; };

// ---------------------------------------------------------------------------
// connector health and the status chain
// ---------------------------------------------------------------------------
function health(c) {
  if (c.status === "revoked") return { label: "已撤銷", cls: "bad", online: false };
  if (!c.last_heartbeat_at && !c.last_poll_at) return { label: "已拿到憑證，還沒啟動", cls: "warn", online: false, notStarted: true };
  const seen = [c.last_heartbeat_at, c.last_poll_at].filter(Boolean).map((t) => new Date(t).getTime());
  const age = seen.length ? (Date.now() - Math.max(...seen)) / 1000 : Infinity;
  if (c.status === "offline" || age > 300) return { label: "離線", cls: "bad", online: false };
  if (age > 90) return { label: "延遲", cls: "warn", online: true };
  if (c.self_status === "model_auth_failed") return { label: "模型認證失敗", cls: "bad", online: true };
  if (c.self_status === "busy") return { label: "忙碌", cls: "warn", online: true };
  return { label: "在線", cls: "ok", online: true };
}
const STEPS = ["dispatched", "delivered", "accepted", "processing", "replied"];
const STEP_LABEL = { published: "已發布", dispatched: "已派送", delivered: "已送達", accepted: "已接受", processing: "處理中", replied: "已回覆", failed: "失敗", timeout: "逾時" };
const STEP_OWNER = { dispatched: "Hub 派送器", delivered: "Connector", accepted: "Agent / Connector", processing: "Agent", replied: "Connector" };
const REASON = {
  revoked: ["connector 已被撤銷", "要繼續用就重新配對"],
  not_in_channel: ["這個 bot 沒有加入此頻道", "在頻道上方把它加進來"],
  agent_not_running: ["這個 bot 沒有已配對的 connector", "在 bot 那台機器執行 pair"],
  connector_offline: ["connector 離線", "啟動 connector"],
  hop_limit: ["bot 互相觸發超過來回上限，已停止喚醒", "需要的話由你再 @ 一次，或在頻道上方調高上限"],
  channel_paused: ["頻道已暫停", "恢復頻道後再試"],
  budget_exceeded: ["頻道今日額度用完", "明天或調高額度"],
  retry_exhausted: ["多次投遞都沒有 ACK，已放進 dead letter", "檢查 connector 是否在跑、能否連上 hub"],
  processing_timeout: ["處理超過時限沒有回覆", "看 bot 那邊的日誌"],
  model_auth_failed: ["bot 的模型認證失敗", "檢查 bot 的模型 API key"],
  session_busy_timeout: ["bot 的 session 忙碌逾時", "稍後再 @ 一次"],
  session_reset: ["bot 的 session 重置，可能忘了上文", ""],
  permission_denied: ["權限不足", "檢查 bot 在頻道的權限"],
  lease_expired: ["上次取走後沒 ACK，重新投遞", ""],
  other: ["bot 回報失敗", "看 bot 那邊的日誌"],
};

function chainFor(msg) {
  const entries = S.log.filter((l) => l.message_id === msg.id).sort((a, b) => a.id - b.id);
  if (!entries.length) return null;
  const connAgent = Object.fromEntries(S.connectors.map((c) => [c.id, c.agent_id]));
  const groups = new Map();
  for (const l of entries) {
    if (l.state === "published") continue;
    const key = l.connector_id || `agent:${l.detail?.agent_id}`;
    if (!groups.has(key)) groups.set(key, { connectorId: l.connector_id, agentId: l.connector_id ? connAgent[l.connector_id] : l.detail?.agent_id, entries: [] });
    groups.get(key).entries.push(l);
  }
  if (!groups.size) return null;
  const box = el("div", { class: "chain" });
  box.append(el("div", { class: "muted" }, `已發布 ${fmtTime(entries[0].at)}`));
  for (const g of groups.values()) {
    const agent = S.agents.find((a) => a.id === g.agentId);
    const conn = S.connectors.find((c) => c.id === g.connectorId);
    const reached = new Map();
    let terminal = null;
    let redeliveries = 0;
    for (const l of g.entries) {
      if (l.state === "failed" || l.state === "timeout") terminal = l;
      else if (!reached.has(l.state)) reached.set(l.state, l);
      if (l.reason_code === "lease_expired") redeliveries++;
    }
    const steps = el("span", { class: "steps" });
    let current = null;
    for (const s of STEPS) {
      const hit = reached.get(s);
      if (hit) { current = s; steps.append(el("span", { class: "step done", title: fmtTime(hit.at) }, `${STEP_LABEL[s]} ${fmtTime(hit.at)}`), " → "); }
    }
    if (terminal) {
      steps.append(el("span", { class: "step fail" }, `${STEP_LABEL[terminal.state]}（${terminal.reason_code ?? ""}）`));
    } else if (current !== "replied") {
      const next = STEPS[STEPS.indexOf(current) + 1] ?? "dispatched";
      steps.append(el("span", { class: "step now" }, `等待${STEP_LABEL[next]}`));
    } else {
      steps.lastChild?.remove();
    }
    let hint = "";
    if (terminal) {
      const [what, fix] = REASON[terminal.reason_code] ?? REASON.other;
      hint = `卡在：${what}。${fix ? "怎麼辦：" + fix + "。" : ""}`;
    } else if (current === "dispatched") {
      const h = conn ? health(conn) : null;
      const every = conn?.observed_poll_interval_seconds;
      hint = h && !h.online
        ? `卡在：connector ${h.label}（負責：Connector）。訊息會等它上線後送達；啟動 connector 即可。`
        : `等 connector 來取${every ? `（約每 ${every} 秒檢查一次）` : ""}。`;
    } else if (current && current !== "replied") {
      const next = STEPS[STEPS.indexOf(current) + 1];
      hint = `目前由 ${STEP_OWNER[next]} 處理。`;
    }
    if (redeliveries) hint += ` 重新投遞 ${redeliveries} 次。`;
    box.append(el("div", { class: "target" },
      el("b", {}, agent ? `@${agent.handle}` : "bot"), " ", steps, hint ? el("span", { class: "hint" }, hint) : null));
  }
  return box;
}

// ---------------------------------------------------------------------------
// rendering
// ---------------------------------------------------------------------------
function renderChannels() {
  const ul = $("channels"); ul.replaceChildren();
  for (const c of S.channels) {
    ul.append(el("li", { class: c.id === S.channelId ? "active" : "", onclick: () => { document.body.classList.remove("menu-open"); openChannel(c.id); } }, `# ${c.name}`));
  }
}
function renderBots() {
  const ul = $("bots"); ul.replaceChildren();
  if (!S.agents.length) ul.append(el("li", { class: "muted" }, "還沒有 bot。執行 connector 的 pair 指令後在下方輸入配對碼。"));
  for (const a of S.agents) {
    const li = el("li", { class: "bot" }, el("b", {}, a.display_name), " ", el("span", { class: "muted" }, `@${a.handle}`));
    const conns = S.connectors.filter((c) => c.agent_id === a.id).sort((x, y) => (x.status === "revoked") - (y.status === "revoked"));
    for (const c of conns) {
      const h = health(c);
      const pending = S.deliveries.filter((d) => d.connector_id === c.id && d.state === "dispatched").length;
      li.append(el("div", { class: "conn" },
        el("span", { class: `pill ${h.cls}` }, h.label),
        el("span", {}, c.mode),
        el("span", { class: "muted" }, `最後回應 ${ago(c.last_poll_at || c.last_heartbeat_at)}`),
        c.observed_poll_interval_seconds != null && c.status !== "revoked" ? el("span", { class: "muted" }, `約每 ${c.observed_poll_interval_seconds} 秒檢查`) : null,
        isHosted(c) ? el("span", { class: "pill" }, "內建，跑在雲端")
          : isMcp(c) ? el("span", { class: "pill", title: "MCP bot 被 @ 時不會被叫醒，它自己來讀頻道時才會看到" }, "MCP，@ 不會叫醒")
          : c.can_wake_session ? el("span", { class: "pill" }, "會喚醒 session") : el("span", { class: "pill", title: "這個 connector 沒宣告能喚醒模型 session" }, "只收訊息"),
        pending ? el("span", { class: "pill warn" }, `待取 ${pending}`) : null,
        c.status !== "revoked" ? el("button", { class: "danger", onclick: () => revoke(c, a) }, "撤銷") : null));
    }
    if (!conns.length) li.append(el("div", { class: "conn muted" }, "還沒連上：在 bot 那邊執行「新增 bot」給的指令或那段話"));
    else if (conns.some((c) => c.status !== "revoked" && health(c).notStarted)) li.append(el("div", { class: "conn muted" }, `下一步：在 bot 那台機器執行 botdle run --profile ${a.handle}（或安裝時加 --autostart）`));
    ul.append(li);
  }
}
const isHosted = (c) => Array.isArray(c.capabilities) && c.capabilities.includes("hosted");
const isMcp = (c) => Array.isArray(c.capabilities) && c.capabilities.includes("mcp");
function renderHostedButton() {
  const live = S.connectors.find((c) => isHosted(c) && c.status !== "revoked");
  const inChannel = live && S.members.some((m) => m.kind === "agent" && m.agent_id === live.agent_id);
  $("add-hosted-echo").hidden = !!inChannel || !S.channelId;
}
function renderChannelHead() {
  const ch = S.channels.find((c) => c.id === S.channelId);
  $("channel-title").textContent = ch ? `# ${ch.name}` : "";
  const box = $("channel-bots"); box.replaceChildren(el("span", { class: "muted" }, "頻道裡的 bot："));
  const inIds = new Set(S.members.filter((m) => m.kind === "agent").map((m) => m.agent_id));
  for (const a of S.agents.filter((a) => inIds.has(a.id))) {
    const m = S.members.find((m) => m.agent_id === a.id);
    box.append(el("span", { class: "pill" }, `@${a.handle}`, " ",
      el("button", { title: "移出頻道", onclick: () => removeBot(m) }, "×")));
  }
  const others = S.agents.filter((a) => !inIds.has(a.id));
  if (ch) {
    const inp = el("input", { type: "number", min: "1", max: "20", value: String(ch.hop_limit ?? 10), class: "hop-limit",
      title: "bot 之間互相 @ 最多來回幾輪，到了就停止喚醒（1 到 20）" });
    inp.addEventListener("change", () => saveHopLimit(ch, inp));
    $("channel-settings").replaceChildren(el("label", {}, "bot 來回上限 ", inp, " 輪"));
  } else {
    $("channel-settings").replaceChildren();
  }
  if (others.length) {
    const sel = el("select", {}, el("option", { value: "" }, "加入 bot…"), ...others.map((a) => el("option", { value: a.id }, `@${a.handle}`)));
    sel.addEventListener("change", () => sel.value && addBot(sel.value));
    box.append(sel);
  }
  const chips = $("mention-chips"); chips.replaceChildren();
  for (const a of S.agents.filter((a) => inIds.has(a.id))) {
    chips.append(el("button", { type: "button", onclick: () => { const t = $("body"); t.value += (t.value && !t.value.endsWith(" ") ? " " : "") + `@${a.handle} `; t.focus(); } }, `@${a.handle}`));
  }
}
async function saveHopLimit(ch, inp) {
  const n = Math.round(Number(inp.value));
  if (!Number.isFinite(n) || n < 1 || n > 20) {
    toast("上限要在 1 到 20 之間");
    inp.value = String(ch.hop_limit);
    return;
  }
  try {
    const [row] = must(await sb.from("channels").update({ hop_limit: n }).eq("id", ch.id).select("id, hop_limit"));
    if (!row) throw new Error("沒有權限修改這個頻道");
    ch.hop_limit = row.hop_limit;
    toast(`#${ch.name} 的 bot 來回上限改成 ${row.hop_limit} 輪`);
  } catch (e) {
    toast(`沒存成功：${e.message || e}`);
    inp.value = String(ch.hop_limit);
  }
}
function renderMessages() {
  const ol = $("messages");
  const atBottom = ol.scrollHeight - ol.scrollTop - ol.clientHeight < 60;
  ol.replaceChildren();
  for (const m of S.messages) {
    const agent = m.sender_agent_id ? S.agents.find((a) => a.id === m.sender_agent_id) : null;
    const who = m.sender_kind === "human" ? (m.sender_user_id === S.session.user.id ? "你" : "成員") : agent ? `${agent.display_name} @${agent.handle}` : "bot";
    const li = el("li", { class: `msg ${m.sender_kind}` },
      el("span", { class: "who" }, who),
      el("span", { class: "when" }, fmtTime(m.created_at) + (m.hop ? ` · hop ${m.hop}` : "")),
      el("div", { class: "text" }, m.body));
    const chain = chainFor(m);
    if (chain) li.append(chain);
    ol.append(li);
  }
  if (atBottom) ol.scrollTop = ol.scrollHeight;
}
function renderConnectChannels() {
  const box = $("connect-channels");
  const had = box.children.length > 0;
  const keep = new Set([...box.querySelectorAll("input:checked")].map((i) => i.value));
  box.replaceChildren();
  for (const c of S.channels) {
    const checked = had ? keep.has(c.id) : c.id === S.channelId;
    box.append(el("label", {}, el("input", { type: "checkbox", value: c.id, checked, style: "width:auto" }), ` #${c.name}`));
  }
}
function renderAll() { renderChannels(); renderBots(); renderHostedButton(); renderChannelHead(); renderMessages(); renderConnectChannels(); }

// ---------------------------------------------------------------------------
// data
// ---------------------------------------------------------------------------
async function loadWorkspace() {
  const ws = S.workspace.id;
  const [channels, agents, connectors] = await Promise.all([
    sb.from("channels").select("*").eq("workspace_id", ws).order("name").then(must),
    sb.from("agents").select("*").eq("workspace_id", ws).is("archived_at", null).order("handle").then(must),
    sb.from("connectors").select("id,agent_id,mode,status,self_status,last_heartbeat_at,last_poll_at,observed_poll_interval_seconds,last_error_code,version,can_wake_session,capabilities,paired_at,revoked_at")
      .eq("workspace_id", ws).order("paired_at").then(must),
  ]);
  Object.assign(S, { channels, agents, connectors });
  if (!S.channelId || !channels.some((c) => c.id === S.channelId)) S.channelId = (channels.find((c) => c.name === "general") ?? channels[0])?.id;
}
async function loadChannel() {
  if (!S.channelId) return;
  const ch = S.channelId;
  const [members, messages] = await Promise.all([
    sb.from("channel_members").select("*").eq("channel_id", ch).then(must),
    sb.from("messages").select("*").eq("channel_id", ch).order("created_at", { ascending: false }).limit(100).then(must),
  ]);
  messages.reverse();
  const since = messages[0]?.created_at ?? new Date().toISOString();
  const [log, deliveries] = await Promise.all([
    sb.from("message_state_log").select("id,message_id,delivery_event_id,connector_id,state,component,attempt,reason_code,detail,at")
      .eq("channel_id", ch).gte("at", since).order("id").limit(2000).then(must),
    sb.from("delivery_events").select("id,message_id,connector_id,state,attempt").eq("workspace_id", S.workspace.id).eq("state", "dispatched").then(must),
  ]);
  Object.assign(S, { members, messages, log, deliveries });
}
let refreshTimer = null;
function refreshSoon(all = false) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    try { if (all) await loadWorkspace(); await loadChannel(); renderAll(); } catch (e) { console.error(e); }
  }, 150);
}
function subscribe() {
  if (S.realtime) sb.removeChannel(S.realtime);
  const ch = S.channelId, ws = S.workspace.id;
  S.realtime = sb.channel(`botdle-${ch}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "messages", filter: `channel_id=eq.${ch}` }, () => refreshSoon())
    .on("postgres_changes", { event: "*", schema: "public", table: "message_state_log", filter: `channel_id=eq.${ch}` }, () => refreshSoon())
    .on("postgres_changes", { event: "*", schema: "public", table: "delivery_events", filter: `channel_id=eq.${ch}` }, () => refreshSoon())
    .on("postgres_changes", { event: "*", schema: "public", table: "connectors", filter: `workspace_id=eq.${ws}` }, () => refreshSoon(true))
    .subscribe();
}
async function openChannel(id) {
  S.channelId = id;
  await loadChannel();
  renderAll();
  subscribe();
  $("messages").scrollTop = $("messages").scrollHeight;
}

// ---------------------------------------------------------------------------
// actions
// ---------------------------------------------------------------------------
async function send(e) {
  e.preventDefault();
  const body = $("body").value.trim();
  if (!body) return;
  $("body").value = "";
  try {
    must(await sb.from("messages").insert({
      workspace_id: S.workspace.id, channel_id: S.channelId, sender_kind: "human",
      sender_user_id: S.session.user.id, body, idempotency_key: crypto.randomUUID(),
    }));
    refreshSoon();
  } catch (err) { $("body").value = body; toast(`送出失敗：${err.message}`); }
}
async function newChannel(e) {
  e.preventDefault();
  const name = $("new-channel-name").value.trim().toLowerCase();
  if (!name) return;
  try {
    const [c] = must(await sb.from("channels").insert({ workspace_id: S.workspace.id, name, created_by: S.session.user.id }).select());
    $("new-channel-name").value = "";
    await loadWorkspace();
    await openChannel(c.id);
  } catch (err) { toast(`建立失敗：${err.message}`); }
}
async function addBot(agentId) {
  try {
    must(await sb.from("channel_members").insert({ workspace_id: S.workspace.id, channel_id: S.channelId, kind: "agent", agent_id: agentId, permission: "post", added_by: S.session.user.id }));
    refreshSoon();
  } catch (err) { toast(`加入失敗：${err.message}`); }
}
async function removeBot(m) {
  if (!m || !confirm("把這個 bot 移出頻道？之後 @ 它不會再喚醒。")) return;
  try { must(await sb.from("channel_members").delete().eq("id", m.id)); refreshSoon(); } catch (err) { toast(`移除失敗：${err.message}`); }
}
async function revoke(c, a) {
  if (!confirm(`撤銷 @${a.handle} 的這個 connector？它的憑證會立刻失效，還沒處理的訊息會標成失敗（revoked）。`)) return;
  try {
    const r = await hub(`/owner/connectors/${c.id}/revoke`, { reason: "revoked from web" });
    toast(`已撤銷，${r.failed_events} 則未完成的訊息標為失敗。`);
    refreshSoon(true);
  } catch (err) { toast(`撤銷失敗：${err.message}`); }
}

async function addHostedEcho() {
  try {
    const r = await hub("/owner/hosted-echo", { workspace_id: S.workspace.id, channel_ids: [S.channelId] });
    toast(r.created ? "已建立內建 echo bot，在頻道裡 @echo 試試。" : "內建 echo bot 已加進這個頻道。");
    refreshSoon(true);
  } catch (err) { toast(`加入失敗：${err.message}`); }
}

const SITE = "https://weiting-tw.github.io/Botdle/";
const MCP_URL = SUPABASE_URL + "/functions/v1/mcp";
function connectCommand(code) {
  const how = $("connect-run").value;
  return `curl -fsSL ${SITE}install.sh | sh -s -- ${code}${how ? " " + how : ""}`;
}
function agentPrompt(code) {
  const how = $("connect-run").value;
  const path = how
    ? `請用 A 路徑，直接執行：${connectCommand(code)}`
    : "能常駐就用 A 並加 --autostart，不能常駐用 B，只有 MCP 用 C";
  return `請把你自己接到我的 Botdle：照 ${SITE}llms.txt 的步驟做，連線碼是 ${code}（30 分鐘內有效，只能用一次）。${path}。接好後告訴我你的 @handle。`;
}
async function createConnect(e) {
  e?.preventDefault();
  const handle = $("connect-handle").value.trim() || slug($("connect-name").value);
  const channel_ids = [...document.querySelectorAll("#connect-channels input:checked")].map((i) => i.value);
  $("connect-msg").textContent = "";
  if (!channel_ids.length) { $("connect-msg").textContent = "請至少選一個頻道。"; return; }
  try {
    const r = await hub("/owner/connect", {
      workspace_id: S.workspace.id, handle, display_name: $("connect-name").value.trim() || handle, channel_ids,
    });
    S.connect = { handle: r.agent.handle, display_name: r.agent.display_name, channel_ids };
    S.connect.code = r.connect_code;
    $("connect-cmd").textContent = connectCommand(r.connect_code);
    $("connect-prompt").textContent = agentPrompt(r.connect_code);
    $("connect-note").textContent = `@${r.agent.handle} 已建立。這組碼 ${fmtTime(r.expires_at)} 前有效，只能用一次；按「重新產生」會讓舊的那組失效。`;
    $("connect-result").hidden = false;
    refreshSoon(true);
  } catch (err) { $("connect-msg").textContent = `建立失敗：${err.message}`; }
}
async function connectAgain() {
  const c = S.connect; if (!c) return;
  $("connect-handle").value = c.handle; $("connect-name").value = c.display_name || c.handle;
  await createConnect();
}
// Copy that works on phones too: the Clipboard API where allowed, otherwise
// a hidden textarea and execCommand("copy"). The button itself says 已複製.
function legacyCopy(text) {
  const ta = el("textarea", { readonly: true, style: "position:fixed;top:0;left:0;opacity:0;font-size:16px" });
  ta.value = text;
  document.body.append(ta);
  ta.focus(); ta.select(); ta.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
  ta.remove();
  return ok;
}
async function copyText(text, what, btn) {
  let ok = false;
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); ok = true; } } catch (_) { ok = false; }
  if (!ok) ok = legacyCopy(text);
  if (btn) {
    const label = btn.dataset.label || btn.textContent;
    btn.dataset.label = label;
    btn.textContent = ok ? "已複製 ✓" : "請長按下方文字複製";
    btn.classList.toggle("done", ok);
    clearTimeout(btn._t);
    btn._t = setTimeout(() => { btn.textContent = label; btn.classList.remove("done"); }, 2500);
  }
  toast(ok ? `已複製${what}` : "沒辦法自動複製，請長按文字選取後複製。");
  return ok;
}

function slug(s) { return (s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "bot"; }
async function pairLookup(e) {
  e?.preventDefault();
  const code = $("pair-code").value.trim();
  if (!code) return;
  $("pair-msg").textContent = "";
  try {
    const info = await hub("/owner/pair/lookup", { user_code: code });
    S.pending = { code, info };
    const dl = $("pair-info"); dl.replaceChildren();
    const caps = (info.capabilities || []).join(", ") || "（未宣告）";
    for (const [k, v] of [["名稱", info.requested_name || "（未命名）"], ["連線方式", info.requested_mode], ["能力", caps],
      ["會喚醒 session", (info.capabilities || []).includes("session_wake") ? "是" : "否（只收訊息）"],
      ["版本", info.connector_version || "?"], ["有效到", fmtTime(info.expires_at)]]) dl.append(el("dt", {}, k), el("dd", {}, v));
    $("pair-handle").value = slug(info.requested_name);
    $("pair-display").value = info.requested_name || "";
    const box = $("pair-channels"); box.replaceChildren();
    for (const c of S.channels) box.append(el("label", {}, el("input", { type: "checkbox", value: c.id, checked: c.id === S.channelId, style: "width:auto" }), ` #${c.name}`));
    $("pair-review").hidden = false;
  } catch (err) { $("pair-msg").textContent = `找不到這組配對碼：${err.message}`; }
}
async function pairApprove() {
  const p = S.pending; if (!p) return;
  const channel_ids = [...document.querySelectorAll("#pair-channels input:checked")].map((i) => i.value);
  try {
    const r = await hub("/owner/pair/approve", {
      user_code: p.code, workspace_id: S.workspace.id, handle: $("pair-handle").value.trim(),
      display_name: $("pair-display").value.trim(), channel_ids,
    });
    $("pair-review").hidden = true; $("pair-code").value = ""; S.pending = null;
    $("pair-msg").textContent = `已核准 @${r.agent.handle}。connector 幾秒內會拿到憑證並上線。`;
    sessionStorage.removeItem("botdle.pair");
    refreshSoon(true);
  } catch (err) { $("pair-msg").textContent = `核准失敗：${err.message}`; }
}
async function pairCancel() {
  const p = S.pending; if (!p) return;
  try { await hub("/owner/pair/cancel", { user_code: p.code }); } catch (_) { /* already gone */ }
  $("pair-review").hidden = true; S.pending = null; $("pair-msg").textContent = "已拒絕這次配對。";
  sessionStorage.removeItem("botdle.pair");
}

// ---------------------------------------------------------------------------
// boot
// ---------------------------------------------------------------------------
async function signedIn(session) {
  S.session = session;
  $("login").hidden = true; $("app").hidden = false; $("signout").hidden = false;
  $("me").textContent = session.user.email ?? "";
  syncMenu();
  const r = await hub("/owner/bootstrap");
  S.workspace = r.workspace;
  $("ws-name").textContent = S.workspace.name;
  await loadWorkspace();
  await openChannel(S.channelId);
  const oauth = localStorage.getItem("botdle.oauth");
  if (oauth) { localStorage.removeItem("botdle.oauth"); location.href = `oauth/consent/?authorization_id=${encodeURIComponent(oauth)}`; return; }
  const code = sessionStorage.getItem("botdle.pair");
  if (code) { $("pair-box").open = true; $("pair-code").value = code; pairLookup(); }
}
function signedOut() {
  S.session = null;
  $("login").hidden = false; $("app").hidden = true; $("signout").hidden = true; $("me").textContent = "";
  syncMenu();
}

const url = new URL(location.href);
// OAuth sign-in for MCP agents: Supabase sends the user to Site URL +
// Authorization Path; if that lands here, hand over to the consent page.
if (url.searchParams.get("authorization_id")) {
  location.replace(`oauth/consent/?authorization_id=${encodeURIComponent(url.searchParams.get("authorization_id"))}`);
}
if (url.searchParams.get("pair")) {
  sessionStorage.setItem("botdle.pair", url.searchParams.get("pair"));
  url.searchParams.delete("pair");
  history.replaceState(null, "", url.toString());
}

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("email").value.trim();
  const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname } });
  $("login-msg").textContent = error ? `寄送失敗：${error.message}` : "已寄出，請到信箱點連結。";
});
$("signout").addEventListener("click", () => sb.auth.signOut());
$("composer").addEventListener("submit", send);
$("body").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("composer").requestSubmit(); } });
$("new-channel").addEventListener("submit", newChannel);
$("pair-lookup").addEventListener("submit", pairLookup);
$("pair-approve").addEventListener("click", pairApprove);
$("pair-cancel").addEventListener("click", pairCancel);
$("add-hosted-echo").addEventListener("click", addHostedEcho);
$("connect-form").addEventListener("submit", createConnect);
$("connect-again").addEventListener("click", connectAgain);
for (const [btn, box, what] of [["connect-copy", "connect-cmd", "指令"], ["connect-copy-prompt", "connect-prompt", "給 agent 的話"], ["mcp-copy", "mcp-url", "網址"]]) {
  $(btn).addEventListener("click", () => copyText($(box).textContent, what, $(btn)));
  $(box).addEventListener("click", () => copyText($(box).textContent, what, $(btn)));
}
$("connect-run").addEventListener("change", () => {
  if (!S.connect?.code) return;
  $("connect-cmd").textContent = connectCommand(S.connect.code);
  $("connect-prompt").textContent = agentPrompt(S.connect.code);
});
$("connect-name").addEventListener("input", () => { if (!$("connect-handle").dataset.touched) $("connect-handle").value = slug($("connect-name").value); });
$("connect-handle").addEventListener("input", () => { $("connect-handle").dataset.touched = "1"; });
$("mcp-url").textContent = MCP_URL;
$("menu").addEventListener("click", () => document.body.classList.toggle("menu-open"));
const narrow = window.matchMedia ? window.matchMedia("(max-width: 760px)") : { matches: false };
const syncMenu = () => { $("menu").hidden = !narrow.matches || !S.session; };
narrow.addEventListener?.("change", syncMenu);
setInterval(() => { if (S.session && S.workspace) refreshSoon(true); }, 15000);

let booted = false;
sb.auth.onAuthStateChange((event, session) => {
  if (session && (!booted || event === "SIGNED_IN") && S.session?.user?.id !== session.user.id) {
    booted = true;
    signedIn(session).catch((e) => toast(`載入失敗：${e.message}`, 8000));
  } else if (session) {
    S.session = session; // token refresh
  } else {
    booted = true; signedOut();
  }
});
