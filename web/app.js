// Botdle web page: sign in, channels, pairing, messages and the status chain.
// Humans read and write through Supabase with Row Level Security; owner-only
// actions (bootstrap, pairing approval, revoke) go through the hub API with
// the signed-in user's access token.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, HUB_API } from "./config.js";

const sb = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
const $ = (id) => document.getElementById(id);
const S = {
  session: null, workspace: null, channels: [], agents: [], goneAgents: [], connectors: [],
  channelId: null, members: [], messages: [], log: [], deliveries: [], approvals: [], assignments: [],
  pending: null, connect: null,
  // The live connection: the current subscription, when it was started, and
  // since when it is down (0: it is up). refreshedAt: the last full read.
  realtime: null, subscribedAt: 0, downSince: 0, refreshedAt: 0,
  openSteps: new Set(),
  botId: null, // the bot whose sheet is open
  // Attachments: files picked in the composer, signed download URLs by path
  // ({url, exp} or {failed, exp}), and the <img>/<video>/<audio> shown for each
  // path, reused across re-renders so what is playing keeps playing.
  // broken: files this browser turned out not to show, by path, with why.
  files: [], urls: new Map(), media: new Map(), mediaErrors: new Map(), broken: new Map(), sending: false,
};
// What the hub accepts (it checks again).
const ATTACH_LIMIT = {
  "image/png": 10 << 20, "image/jpeg": 10 << 20, "image/webp": 10 << 20, "image/gif": 10 << 20,
  "image/heic": 25 << 20, "image/avif": 25 << 20, "image/bmp": 25 << 20,
  "video/mp4": 50 << 20, "video/webm": 50 << 20, "video/quicktime": 50 << 20, "video/3gpp": 50 << 20, "video/x-matroska": 50 << 20,
  "audio/mpeg": 25 << 20, "audio/mp4": 25 << 20, "audio/aac": 25 << 20, "audio/ogg": 25 << 20, "audio/wav": 25 << 20,
  "audio/flac": 25 << 20, "audio/webm": 25 << 20,
  "application/pdf": 25 << 20, "text/plain": 25 << 20, "application/octet-stream": 25 << 20,
};
// The hub stores a file as one of the types above, picked from its type and
// name (private.attachment_type); these follow the same rules so the
// composer can show the right preview and refuse early. The hub decides.
const SAME_TYPE = {
  "image/jpg": "image/jpeg", "image/heif": "image/heic", "image/heic-sequence": "image/heic", "image/heif-sequence": "image/heic", "image/x-ms-bmp": "image/bmp",
  "video/x-m4v": "video/mp4", "video/3gpp2": "video/3gpp", "video/matroska": "video/x-matroska",
  "audio/mp3": "audio/mpeg", "audio/m4a": "audio/mp4", "audio/x-m4a": "audio/mp4", "audio/x-aac": "audio/aac", "audio/opus": "audio/ogg",
  "application/ogg": "audio/ogg", "audio/x-wav": "audio/wav", "audio/wave": "audio/wav", "audio/vnd.wave": "audio/wav", "audio/x-flac": "audio/flac",
};
const MEDIA_EXT = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", heic: "image/heic", heif: "image/heic", avif: "image/avif", bmp: "image/bmp",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime", "3gp": "video/3gpp", "3g2": "video/3gpp", mkv: "video/x-matroska",
  mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", wav: "audio/wav", flac: "audio/flac",
};
const OFFICE_EXT = new Set("docx docm dotx pptx pptm ppsx potx xlsx xlsm xltx".split(" "));
const TEXT_EXT = new Set(("txt md markdown csv tsv log json jsonl xml yaml yml toml ini conf env diff patch srt vtt ics "
  + "html htm svg css js mjs cjs jsx ts tsx vue py rb php java kt swift go rs c h cpp hpp cs csproj sln sql sh bash zsh "
  + "ps1 bat cmd lua r tex").split(" "));
const BLOCKED_EXT = new Set(("exe msi msp msix appx com scr pif cpl hta lnk vbs vbe jse wsf wsh apk apks xapk aab ipa "
  + "dmg pkg deb rpm appimage jar").split(" "));
const TEXT_PREVIEW = 512 * 1024; // bytes of a text file shown
const SIGNED_PREFIX = `${SUPABASE_URL}/storage/v1/object/sign/`;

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
  // As a popover it also shows above an open sheet.
  try { t.hidePopover?.(); t.showPopover?.(); } catch { /* shown as a plain box */ }
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms);
}
const icon = (name) => el("span", { class: `i i-${name}`, "aria-hidden": "true" });
function openSheet(id) {
  const d = $(id);
  if (d.open) return;
  if (d.showModal) d.showModal(); else d.open = true;
}
function closeSheet(id) {
  const d = $(id);
  if (!d.open) return;
  if (d.close) d.close(); else d.open = false;
}
// Asks before something that can't be undone, or that stops a bot. False
// when closed any other way than with the button that says what happens.
function ask(title, text, yes, danger = true) {
  $("ask-title").textContent = title; $("ask-text").textContent = text;
  $("ask-yes").textContent = yes; $("ask-yes").classList.toggle("danger", danger);
  ask.answer?.(false); // one question at a time
  openSheet("ask");
  return new Promise((done) => {
    ask.answer = (v) => { ask.answer = null; closeSheet("ask"); done(v); };
  });
}
// Hub and Supabase errors come back in English; say them in plain Chinese with a fix.
function friendly(err) {
  const raw = String(err?.message || err || "");
  const limit = raw.match(/over the (\d+) MB limit/i);
  if (limit) return `檔案太大，這種檔案最多 ${limit[1]} MB`;
  const table = [
    [/programs and installers/i, "不能傳程式或安裝檔（exe、apk、msi、dmg 等）"],
    [/file type .* is not allowed|which is not allowed|mime type/i, "這種檔案不能傳"],
    [/was not uploaded|upload did not finish/i, "附件沒有上傳完成，請再送一次"],
    [/at most 10 attachments/i, "一則訊息最多 10 個附件"],
    [/cannot post in this channel/i, "你不能在這個頻道發言"],
    [/still connected/i, "這個 bot 還連著，先撤銷它的連線再刪除"],
    [/failed to fetch|networkerror|load failed|network request failed/i, "連不到伺服器，檢查網路後再試一次"],
    [/sign in again|jwt|unauthorized|invalid claim/i, "登入過期了，請重新整理頁面再登入"],
    [/rate limit|too many|security purposes/i, "寄太多次了，請過幾分鐘再試（每小時只能寄幾封登入信）"],
    [/duplicate key|already exists/i, "這個名字已經有人用了，換一個試試"],
    [/not in that channel/i, "這個 bot 不在那個頻道"],
    [/handle/i, "@ 後面的名字只能用英文小寫、數字、- 或 _，開頭要是英數"],
    [/invalid.*email|email.*invalid/i, "Email 格式不對"],
  ];
  for (const [re, zh] of table) if (re.test(raw)) return zh;
  return raw || "發生錯誤，請再試一次";
}
const hhmm = (iso) => iso ? new Date(iso).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" }) : "";
const fmtTime = (iso) => iso ? new Date(iso).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
function ago(iso) {
  if (!iso) return "從未";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return "1 分鐘內";
  if (s < 3600) return `${Math.round(s / 60)} 分鐘前`;
  if (s < 86400) return `${Math.round(s / 3600)} 小時前`;
  return `${Math.round(s / 86400)} 天前`;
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
const hasCap = (c, cap) => Array.isArray(c.capabilities) && c.capabilities.includes(cap);
const isHosted = (c) => hasCap(c, "hosted");
const isMcp = (c) => hasCap(c, "mcp");
// Runs the botdle connector on some computer: it says so in its version. Until
// it first starts, the version is the one the connect code was made with.
const isProgram = (c) => !isHosted(c) && !isMcp(c) && (!c.version || /^(botdle-py\/|web-connect$)/.test(c.version));
// Anything else talks to the hub by itself and comes by now and then, for
// example from a schedule in the cloud: there is nothing to restart.
const isVisitor = (c) => !isHosted(c) && !isMcp(c) && !isProgram(c);
const hasStarted = (c) => !!(c.last_heartbeat_at || c.last_poll_at);
function health(c) {
  if (c.status === "revoked") return { label: "已撤銷", cls: "bad", online: false };
  if (!hasStarted(c)) return { label: "已拿到憑證，還沒啟動", cls: "warn", online: false, notStarted: true };
  const seen = [c.last_heartbeat_at, c.last_poll_at].filter(Boolean).map((t) => new Date(t).getTime());
  const age = (Date.now() - Math.max(...seen)) / 1000;
  // An MCP bot has no program that keeps running: between visits it is not
  // broken, so it never counts as offline.
  if (isMcp(c)) return age > 300 ? { label: "MCP 待命", cls: "", online: true } : { label: "在線", cls: "ok", online: true };
  // The gap measured last can be shorter than the schedule (someone made it
  // look twice), so a visitor is only late after three hours at least.
  if (isVisitor(c) && age > 300) {
    return age > Math.max(3 * 3600, (c.observed_poll_interval_seconds ?? 0) * 3)
      ? { label: "很久沒來收", cls: "warn", online: false, overdue: true } : { label: "定時來收", cls: "", online: true };
  }
  // A bot that checks every few minutes is not late between two checks. The
  // measured gap also holds the last outage, so it counts for 10 minutes at most.
  const every = Math.min(c.observed_poll_interval_seconds ?? 0, 600);
  if (c.status === "offline" || age > Math.max(300, every * 3)) return { label: "離線", cls: "bad", online: false, offline: true };
  if (age > Math.max(90, every * 2)) return { label: "回應變慢", cls: "warn", online: true };
  if (c.self_status === "model_auth_failed") return { label: "模型認證失敗", cls: "bad", online: true, authFailed: true };
  if (c.self_status === "busy") return { label: "忙碌中", cls: "warn", online: true };
  return { label: "在線", cls: "ok", online: true };
}
const everyText = (secs) => secs < 120 ? `${secs} 秒` : secs < 5400 ? `${Math.round(secs / 60)} 分鐘` : `${Math.round(secs / 3600)} 小時`;
const lastSeen = (c) => ago(c.last_poll_at || c.last_heartbeat_at);
const runCmd = (handle) => `botdle run --profile ${handle}`;
// What the owner should do about a connector, in one sentence, or null.
function fixFor(c, handle) {
  const h = health(c);
  if (h.overdue) return { text: `它${lastSeen(c)}來收過訊息，之後就沒再來，比平常久。它不是用電腦上的 botdle 程式接的，請到它自己的平台看排程還有沒有在跑。`, cmd: null };
  if (h.offline && isHosted(c)) return { text: "它是內建的 bot，跑在雲端，現在沒有回應。電腦上不用做什麼，過幾分鐘再看。", cmd: null };
  if (h.notStarted && !isProgram(c)) return { text: "它拿到憑證了，但還沒來收過訊息，所以 @ 它不會回。請到它自己的平台把它啟動。", cmd: null };
  if (h.notStarted) return { text: "它拿到憑證了，但程式還沒跑起來，所以 @ 它不會回。在那台機器執行：", cmd: runCmd(handle) };
  if (h.offline) return { text: "它那台機器上的程式停了（或那台電腦睡著了）。重新啟動：", cmd: runCmd(handle) };
  if (h.authFailed) return { text: "它連得上，但它自己的模型 API key 失效了。到那台機器更新 key 後重啟。", cmd: null };
  return null;
}
const STEPS = ["dispatched", "delivered", "accepted", "processing", "replied"];
const STEP_LABEL = { published: "已發布", dispatched: "已派送", delivered: "已送達", accepted: "已接受", processing: "處理中", replied: "已回覆", failed: "失敗", timeout: "逾時" };
// Where a message is with a bot, in the words of someone who waits for an answer.
const NOW_LABEL = { published: "正在送出", dispatched: "等它來收", delivered: "收到了，準備處理", accepted: "收到了，準備處理", processing: "處理中" };
const REASON = {
  revoked: ["這個 bot 的連線已被撤銷", "要繼續用就到「新增 bot」用同一個 @名字 拿一組新連線碼"],
  not_in_channel: ["這個 bot 沒有加入此頻道", "按右上的頻道設定把它加進來"],
  agent_not_running: ["這個 bot 還沒連上", "把「新增 bot」給的那段話貼給它"],
  connector_offline: ["bot 的程式離線", "到那台機器重新啟動它"],
  hop_limit: ["bot 之間來回的輪數到上限了，所以停下來", "需要的話由你再 @ 一次，或在頻道設定調高上限"],
  human_only: ["這個 bot 只接受真人直接下的指令，bot 的 @ 不會叫醒它", "由你直接 @ 它一次"],
  channel_paused: ["頻道已暫停", "恢復頻道後再試"],
  budget_exceeded: ["頻道今日額度用完", "明天或調高額度"],
  retry_exhausted: ["送了好幾次都沒收到 bot 確認，已放棄", "確認那台機器上的程式有在跑、網路連得上"],
  task_overdue: ["到期限時還沒交回結果", ""],
  reassigned: ["任務已改派給別的 bot", ""],
  processing_timeout: ["處理超過時限沒有回覆", "看 bot 那邊的日誌"],
  model_auth_failed: ["bot 的模型認證失敗", "檢查 bot 的模型 API key"],
  session_busy_timeout: ["bot 的 session 忙碌逾時", "稍後再 @ 一次"],
  session_reset: ["bot 的 session 重置，可能忘了上文", ""],
  permission_denied: ["權限不足", "檢查 bot 在頻道的權限"],
  lease_expired: ["上次取走後沒確認，重新送一次", ""],
  other: ["bot 回報失敗", "看 bot 那邊的日誌"],
};

// One line per @mentioned bot: where the message is now, and what to do if
// it is stuck. Tapping the line shows every step with its time.
function chainFor(msg) {
  const entries = S.log.filter((l) => l.message_id === msg.id).sort((a, b) => a.id - b.id);
  if (!entries.length) return null;
  const connAgent = Object.fromEntries(S.connectors.map((c) => [c.id, c.agent_id]));
  const groups = new Map();
  for (const l of entries) {
    if (l.state === "published") continue;
    const key = l.connector_id || `agent:${l.detail?.agent_id}`;
    if (!groups.has(key)) groups.set(key, { connectorId: l.connector_id, agentId: l.connector_id ? connAgent[l.connector_id] ?? l.detail?.agent_id : l.detail?.agent_id, entries: [] });
    groups.get(key).entries.push(l);
  }
  if (!groups.size) return null;
  const box = el("div", { class: "chain" });
  for (const g of groups.values()) {
    const agent = S.agents.find((a) => a.id === g.agentId);
    const conn = S.connectors.find((c) => c.id === g.connectorId);
    const who = agent ? `@${agent.handle}` : "bot";
    const reached = new Map();
    let terminal = null;
    let redeliveries = 0;
    for (const l of g.entries) {
      if (l.state === "failed" || l.state === "timeout") terminal = l;
      else if (!reached.has(l.state)) reached.set(l.state, l);
      if (l.reason_code === "lease_expired") redeliveries++;
    }
    let current = null;
    for (const s of STEPS) if (reached.has(s)) current = s;
    let cls, icon, summary, hint = "";
    if (terminal) {
      const [what, fix] = REASON[terminal.reason_code] ?? REASON.other;
      cls = "fail"; icon = "✗"; summary = `${STEP_LABEL[terminal.state]}：${what}`;
      if (fix) hint = `怎麼辦：${fix}。`;
      if (terminal.reason_code === "not_in_channel" && agent && S.members.some((m) => m.agent_id === agent.id)) {
        hint = "它現在已經在這個頻道了，再 @ 它一次就好。";
      } else if (terminal.reason_code === "not_in_channel" && agent) {
        hint = el("span", {}, "可以直接把它加進來，再 @ 一次。",
          el("button", { type: "button", class: "small-btn", onclick: () => addBot(agent.id) }, `把 @${agent.handle} 加進這個頻道`));
      }
    } else if (current === "replied") {
      const secs = Math.round((new Date(reached.get("replied").at) - new Date(entries[0].at)) / 1000);
      cls = "ok"; icon = "✓"; summary = `已回覆${secs >= 0 ? `（${secs < 60 ? secs + " 秒" : Math.round(secs / 60) + " 分鐘"}）` : ""}`;
    } else {
      cls = "now"; icon = ""; summary = NOW_LABEL[current ?? "published"];
      if (current === "dispatched") {
        const fix = conn && agent ? fixFor(conn, agent.handle) : null;
        const every = conn?.observed_poll_interval_seconds;
        if (fix) cls = "now stuck";
        hint = fix ? el("span", {}, `卡在 bot 那邊：${fix.text}`, fix.cmd ? cmdRow(fix.cmd) : null, "它上線後會自動收到這則。")
          : conn && isMcp(conn) ? `它用 MCP 連，要等它自己來讀訊息時才會收到這則。上次來：${lastSeen(conn)}。`
          : conn && isVisitor(conn) ? `它會定時來收訊息，下次來就會收到這則。上次來收：${lastSeen(conn)}${every ? `，和再前一次隔了 ${everyText(every)}` : ""}。`
          : `等 bot 來取${every ? `（它約每 ${everyText(every)}檢查一次）` : ""}。`;
      }
    }
    if (redeliveries && typeof hint === "string") hint += ` 重新送了 ${redeliveries} 次。`;
    const steps = el("div", { class: "steps" });
    for (const s of STEPS) { const hit = reached.get(s); if (hit) steps.append(el("span", { class: "step done" }, `${STEP_LABEL[s]} ${fmtTime(hit.at)}`)); }
    if (terminal) steps.append(el("span", { class: "step fail" }, `${STEP_LABEL[terminal.state]} ${fmtTime(terminal.at)}${terminal.reason_code ? ` · ${terminal.reason_code}` : ""}`));
    const key = `${msg.id}|${g.connectorId ?? g.agentId}`;
    const more = el("details", { class: "more", ontoggle: (e) => { if (e.target.open) S.openSteps.add(key); else S.openSteps.delete(key); } },
      el("summary", { class: "line", title: "看每一步" }, el("span", { class: "icon", "aria-hidden": "true" }, icon), el("span", {}, el("b", {}, who), " ", summary)), steps);
    if (S.openSteps.has(key)) more.open = true;
    box.append(el("div", { class: `target ${cls}` }, more, hint ? el("div", { class: "hint" }, hint) : null));
  }
  return box;
}

// ---------------------------------------------------------------------------
// rendering
// ---------------------------------------------------------------------------
// A bot's face: eyes and colour come from its handle, so it looks the same
// everywhere. Eyes closed: it is not connected. The dot says how it is.
function hash(text) {
  let n = 2166136261;
  for (const ch of String(text ?? "")) n = Math.imul(n ^ ch.codePointAt(0), 16777619) >>> 0;
  return n ^ (n >>> 15);
}
// Two bots here with the same colour: the newer one takes the next free one.
function faceColor(handle) {
  const sorted = [...S.agents].sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")) || a.handle.localeCompare(b.handle));
  const taken = new Set();
  for (const name of [...sorted.map((a) => a.handle), handle]) {
    let c = (hash(name) >>> 0) % 8;
    if (taken.size < 8) while (taken.has(c)) c = (c + 1) % 8;
    if (name === handle) return c;
    taken.add(c);
  }
}
function face(handle, h) {
  const asleep = h && !h.online ? " asleep" : "";
  return el("span", { class: `face f${faceColor(handle)} e${(hash(handle) >>> 4) % 4}${asleep}`, "aria-hidden": "true" }, el("i"), el("i"),
    h ? el("span", { class: `dot ${h.cls}` }) : null);
}
function renderChannels() {
  const ul = $("channels"); ul.replaceChildren();
  for (const c of S.channels) {
    const on = c.id === S.channelId;
    ul.append(el("li", { class: on ? "active" : "", onclick: () => { closeMenu(); openChannel(c.id); } },
      el("button", { type: "button", "aria-current": on && "true" }, el("span", {}, "#"), " ", el("span", { class: "cname" }, c.name))));
  }
}
const cmdRow = (cmd) => el("div", { class: "cmd" }, el("code", {}, cmd), copyChip(cmd, "指令"));
function copyChip(text, what) {
  const b = el("button", { type: "button", class: "small-btn", onclick: () => copyText(text, what, b) }, "複製");
  return b;
}
// The connection that stands for a bot: its newest one not revoked, or null.
const liveConnector = (agentId) => S.connectors.filter((c) => c.agent_id === agentId && c.status !== "revoked").pop() ?? null;
const wasRevoked = (a) => S.connectors.some((c) => c.agent_id === a.id && c.status === "revoked");
// How a bot is, also when it has no connection at all.
function botHealth(a) {
  const c = liveConnector(a.id);
  return c ? health(c) : wasRevoked(a) ? { label: "已撤銷", cls: "bad", online: false } : { label: "還沒連上", cls: "", online: false };
}
const waitingFor = (c) => S.deliveries.filter((d) => d.connector_id === c.id && d.state === "dispatched").length;
function renderBots() {
  const ul = $("bots"); ul.replaceChildren();
  if (!S.agents.length) ul.append(el("li", { class: "side-note" }, "還沒有 bot，接一個進來吧。"));
  for (const a of S.agents) {
    const main = liveConnector(a.id), h = botHealth(a);
    const update = S.connectors.some((c) => c.agent_id === a.id && c.status !== "revoked" && outdated(c));
    const pending = main ? waitingFor(main) : 0;
    ul.append(el("li", { class: "bot", onclick: () => openBot(a.id) },
      el("button", { type: "button", "aria-haspopup": "dialog" }, face(a.handle, h),
        el("span", { class: "bot-text" },
          el("span", { class: "bot-head" }, el("b", {}, a.display_name),
            a.human_only ? el("span", { class: "pill only", title: "高權限 bot：bot 發的訊息不會叫醒它" }, "只聽真人") : null,
            update ? el("span", { class: "pill" }, "有新版") : null),
          el("span", { class: `bot-sub ${h.cls}` }, `${h.label} · @${a.handle}${pending ? ` · ${pending} 則等它來收` : ""}`)))));
  }
  renderBotSheet();
}
function openBot(id) { S.botId = id; renderBotSheet(); openSheet("bot-sheet"); }
// Everything about one bot: how it is, what to do about it, and managing it.
function renderBotSheet() {
  const a = S.agents.find((x) => x.id === S.botId);
  if (!a) { if (S.botId) { S.botId = null; closeSheet("bot-sheet"); } return; }
  const all = S.connectors.filter((c) => c.agent_id === a.id);
  const live = all.filter((c) => c.status !== "revoked");
  const revokedCount = all.length - live.length;
  const main = liveConnector(a.id), h = botHealth(a);
  const owner = S.workspace.owner_id === S.session.user.id;
  $("bot-title").textContent = a.display_name;
  const bits = [];
  if (main) {
    if (isHosted(main)) bits.push("內建，跑在雲端");
    else if (isMcp(main)) bits.push("用 MCP 連：@ 不會叫醒它，它自己來讀時才會回");
    else if (isVisitor(main)) bits.push("不在電腦上常駐，定時來收訊息");
    if (!h.notStarted && !isHosted(main)) bits.push(`${isVisitor(main) ? "上次來收" : "最後回應"} ${lastSeen(main)}`);
    if (main.observed_poll_interval_seconds != null && isProgram(main) && h.online) bits.push(`約每 ${everyText(main.observed_poll_interval_seconds)}檢查一次`);
    if (waitingFor(main)) bits.push(`有 ${waitingFor(main)} 則等它來收`);
  }
  const box = [el("div", { class: "bot-hero" }, face(a.handle, h), el("div", {},
    el("div", {}, el("span", { class: `pill ${h.cls}` }, h.label), a.human_only ? el("span", { class: "pill only" }, "只聽真人") : null),
    el("div", {}, el("b", {}, `@${a.handle}`)),
    bits.length ? el("div", { class: "muted small" }, bits.join(" · ")) : null))];
  const fix = main ? fixFor(main, a.handle) : { text: revokedCount
    ? "連線已撤銷。要再用它，就到「新增 bot」用同一個 @名字 拿一組新連線碼。"
    : "還沒連上：把「新增 bot」給的那段話貼給它。", cmd: null };
  if (fix) box.push(el("div", { class: "fix" }, el("div", {}, fix.text), fix.cmd ? cmdRow(fix.cmd) : null));
  const old = live.find(outdated);
  if (old) box.push(el("div", { class: "fix update" },
    el("div", {}, el("b", {}, `有新版 ${latestVersion.join(".")}`), "。在它那台機器執行這行就會更新並重新啟動，不用新的連線碼："),
    cmdRow(updateCmd())));
  if (owner) box.push(el("div", { class: "section" }, humanOnlySetting(a)));
  const manage = el("div", { class: "section manage" }, el("h3", {}, "連線"));
  for (const c of live) {
    manage.append(el("div", { class: "conn" },
      el("div", { class: "muted small" }, el("span", {}, `連線 ${String(c.id).slice(0, 8)}${c.paired_at ? ` · ${ago(c.paired_at)}連上` : ""}`), c.version && el("span", {}, `版本 ${c.version}`)),
      el("button", { class: "danger", type: "button", onclick: () => revoke(c, a) }, "撤銷")));
  }
  if (live.length) {
    if (live.some(isProgram)) manage.append(el("p", { class: "help" }, "更新程式不用撤銷、刪除，也不用重新產生連線碼。"));
    manage.append(el("p", { class: "help" }, "撤銷後它的憑證立刻失效，要再用得重新產生連線碼。要刪除這個 bot，先撤銷它的連線。"));
    if (revokedCount) manage.append(el("p", { class: "help" }, `以前撤銷過 ${revokedCount} 個連線。`));
  } else { // revoked or never connected: it can be deleted
    manage.append(el("div", { class: "conn" },
      el("span", { class: "muted small" }, revokedCount ? "連線都已撤銷" : "從沒接上"),
      el("button", { class: "danger", type: "button", onclick: () => deleteBot(a) }, "刪除這個 bot")),
    el("p", { class: "help" }, "刪除後它會離開所有頻道，@名字 可以給新的 bot 用；它發過的訊息會留著，顯示為已刪除的 bot。"));
  }
  $("bot-body").replaceChildren(...box, manage);
}
// Only the workspace owner may change it; the hub checks again.
function humanOnlySetting(a) {
  const inp = el("input", { type: "checkbox", class: "human-only", checked: a.human_only });
  inp.addEventListener("change", () => saveHumanOnly(a, inp));
  return el("label", { class: "switch" }, inp, el("span", {}, el("b", {}, "只聽真人的指令"),
    el("span", { class: "help" }, "給高權限的 bot 用：只接受真人直接 @ 它，bot 發的或轉述的訊息不會叫醒它。")));
}
// The newest connector is the one on main, the same file install.sh downloads.
// If it can't be read, no update hint is shown.
const CONNECTOR_SRC = "https://raw.githubusercontent.com/weiting-tw/Botdle/main/connector/botdle.py";
const updateCmd = () => `curl -fsSL ${SITE}install.sh | sh`;
let latestVersion = null;
const versionOf = (s) => /botdle-py\/(\d+)\.(\d+)\.(\d+)/.exec(s ?? "")?.slice(1).map(Number);
async function loadLatestVersion() {
  try {
    const r = await fetch(CONNECTOR_SRC);
    if (r.ok) latestVersion = versionOf(/^VERSION = .*$/m.exec(await r.text())?.[0]);
    if (latestVersion && S.workspace) renderBots();
  } catch { /* offline or blocked */ }
}
function outdated(c) {
  const v = versionOf(c.version);
  if (!v || !latestVersion || !isProgram(c)) return false;
  const i = v.findIndex((n, k) => n !== latestVersion[k]);
  return i >= 0 && v[i] < latestVersion[i];
}
function renderHostedButton() {
  const live = S.connectors.find((c) => isHosted(c) && c.status !== "revoked");
  const inChannel = live && S.members.some((m) => m.kind === "agent" && m.agent_id === live.agent_id);
  $("add-hosted-echo").hidden = !!inChannel || !S.channelId;
}
function renderChannelHead() {
  const ch = S.channels.find((c) => c.id === S.channelId);
  const inIds = new Set(S.members.filter((m) => m.kind === "agent").map((m) => m.agent_id));
  const inBots = S.agents.filter((a) => inIds.has(a.id));
  const online = inBots.filter((a) => botHealth(a).online).length;
  $("channel-title").textContent = ch ? `# ${ch.name}` : "";
  $("channel-sub").textContent = !ch ? "" : inBots.length ? `${inBots.length} 個 bot，${online} 個連著` : "還沒有 bot";
  $("channel-faces").replaceChildren(...inBots.slice(0, 4).map((a) => face(a.handle, botHealth(a))));
  $("channel-gear").hidden = !ch;
  // Don't rebuild the settings under someone's finger (typing a hop limit).
  const busy = $("channel-panel").contains(document.activeElement) && document.activeElement.matches("input");
  if (!busy) renderChannelPanel(ch, inIds, inBots);
  renderMentionChips(inBots);
}
function renderChannelPanel(ch, inIds, inBots) {
  if (!ch) { $("channel-bots").replaceChildren(); $("channel-settings").replaceChildren(); return; }
  $("channel-sheet-title").textContent = `# ${ch.name}`;
  const line = (a, button) => { const h = botHealth(a); return el("div", { class: "member" }, face(a.handle, h),
    el("div", { class: "bot-text" }, el("b", {}, a.display_name), el("span", {}, `@${a.handle} · ${h.label}`)), button); };
  const others = S.agents.filter((a) => !inIds.has(a.id));
  $("channel-bots").replaceChildren(el("h3", {}, "頻道裡的 bot"),
    ...(inBots.length ? [] : [el("p", { class: "muted small" }, "這個頻道還沒有 bot。")]),
    ...inBots.map((a) => {
      const m = S.members.find((m) => m.agent_id === a.id && m.channel_id === S.channelId) ?? S.members.find((m) => m.agent_id === a.id);
      return line(a, el("button", { type: "button", class: "small-btn remove-bot", "aria-label": `把 @${a.handle} 移出頻道`, onclick: () => removeBot(m, a) }, "移出"));
    }),
    ...(others.length ? [el("h3", {}, "可以加進來的 bot"), ...others.map((a) =>
      line(a, el("button", { type: "button", class: "small-btn add-bot", "aria-label": `把 @${a.handle} 加進這個頻道`, onclick: () => addBot(a.id) }, "加入")))] : []));
  const inp = el("input", { type: "number", min: "1", max: "20", inputmode: "numeric", value: String(ch.hop_limit ?? 10), class: "hop-limit", "aria-label": "bot 之間最多來回幾輪（1 到 20）" });
  inp.addEventListener("change", () => saveHopLimit(ch, inp));
  const step = (by) => () => { const n = Number(inp.value) + by; if (n >= 1 && n <= 20) { inp.value = String(n); saveHopLimit(ch, inp); } };
  $("channel-settings").replaceChildren(el("h3", {}, "bot 之間最多來回幾輪"),
    el("p", { class: "help" }, "bot 互相 @ 時，到了這個輪數就停，避免它們一直聊下去。"),
    el("div", { class: "stepper" }, el("button", { type: "button", "aria-label": "減少一輪", onclick: step(-1) }, "−"), inp, el("button", { type: "button", "aria-label": "增加一輪", onclick: step(1) }, "＋"), " 輪"));
}
function renderMentionChips(inBots) {
  const chips = $("mention-chips"); chips.replaceChildren();
  for (const a of inBots) {
    const h = botHealth(a);
    chips.append(el("button", { type: "button", title: h.label, onclick: () => mention(a.handle) },
      face(a.handle, h), `@${a.handle}`, el("span", { class: "sr" }, `（${h.label}）`)));
  }
  chipsEdge();
}
// Fade the right edge while there are more bots to swipe to.
function chipsEdge() {
  const c = $("mention-chips");
  c.classList.toggle("more", c.scrollWidth - c.scrollLeft - c.clientWidth > 8);
}
// The box grows with its text; browsers without field-sizing need a hand.
const growsAlone = !!globalThis.CSS?.supports?.("field-sizing", "content");
function fitBody() {
  if (growsAlone) return;
  const t = $("body");
  t.style.height = "auto";
  if (t.value) t.style.height = `${t.scrollHeight}px`;
}
function mention(handle) {
  const t = $("body");
  if (!new RegExp(`@${handle}(\\s|$)`).test(t.value)) t.value += (t.value && !t.value.endsWith(" ") ? " " : "") + `@${handle} `;
  fitBody();
  t.focus();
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
    toast(`沒存成功：${friendly(e)}`);
    inp.value = String(ch.hop_limit);
  }
}
// ---- cards for task requests, task results and approval requests ----
const CARD_TITLE = { task_request: "任務請求", task_result: "任務結果", approval_request: "核准請求" };
// [label, pill class]
const TASK_STATUS = {
  result: ["已交回結果", "ok"], replied: ["已回覆", "ok"], working: ["處理中", "warn"], waiting: ["待處理", ""],
  failed: ["失敗", "bad"], timeout: ["逾時", "bad"],
  // The bot stopped answering, but the task's deadline has not passed.
  stalled: ["處理中斷", "bad"],
};
const APPROVAL_STATUS = {
  pending: ["待核准", "warn"], approved: ["已核准", "ok"], rejected: ["已拒絕", "bad"], expired: ["已過期", "bad"], cancelled: ["已取消", ""],
};
const pill = ([label, cls], who) => el("span", { class: `pill ${cls}` }, who ? `${who} ${label}` : label);
const personName = (userId) => userId === S.session.user.id ? "你" : "成員";
function botName(id) {
  const a = S.agents.find((x) => x.id === id);
  if (a) return `@${a.handle}`;
  const gone = S.goneAgents.find((x) => x.id === id);
  return gone ? `${gone.display_name}（已刪除的 bot）` : "bot";
}
const senderName = (m) => m.sender_kind === "human" ? personName(m.sender_user_id) : botName(m.sender_agent_id);
const assignment = (messageId, agentId) => S.assignments.find((a) => a.message_id === messageId && a.agent_id === agentId);
// A result from a bot whose task had been given to another one.
const notUsed = (m) => m.sender_kind === "agent" && !!m.reply_to_id && ["text", "task_result"].includes(m.type)
  && assignment(m.reply_to_id, m.sender_agent_id)?.state === "reassigned";
const NOT_USED = ["已改派，不採用", "bad"];
// How far a task is with one bot: its assignment once that is settled, else
// the delivery log. Tasks from before assignments have only the log and results.
function taskStatus(m, agentId) {
  const a = assignment(m.id, agentId);
  if (a?.state === "done") return TASK_STATUS.result;
  if (a?.state === "timeout") return TASK_STATUS.timeout;
  if (a?.state === "reassigned") {
    const to = S.assignments.find((x) => x.id === a.reassigned_to);
    return [to ? `已改派給 ${botName(to.agent_id)}` : "已改派", ""];
  }
  if (S.messages.some((r) => r.type === "task_result" && r.reply_to_id === m.id && r.sender_agent_id === agentId)) return TASK_STATUS.result;
  const perConnector = new Map();
  for (const l of S.log) {
    if (l.message_id !== m.id || (l.detail?.agent_id ?? S.connectors.find((c) => c.id === l.connector_id)?.agent_id) !== agentId) continue;
    perConnector.set(l.connector_id, (perConnector.get(l.connector_id) ?? new Set()).add(l.state));
  }
  const reached = [...perConnector.values()].map((s) => s.has("replied") ? "replied" : s.has("failed") ? "failed" : s.has("timeout") ? "timeout"
    : s.has("processing") || s.has("accepted") ? "working" : "waiting");
  // A bot may run on several machines: the one that got furthest counts.
  const status = ["replied", "working", "waiting", "failed", "timeout"].find((s) => reached.includes(s)) ?? "waiting";
  // Open: a reply so far was only a status, and a time-out only one delivery's.
  return TASK_STATUS[a ? { replied: "working", timeout: "stalled" }[status] ?? status : status];
}
// Everything here goes in as text (el() never parses HTML).
function cardView(m) {
  const from = senderName(m);
  const card = (pills, to, ...rest) => el("div", { class: "card" },
    el("div", { class: "card-head" }, el("b", {}, CARD_TITLE[m.type]), pills),
    el("div", { class: "card-route muted small" }, to ? `${from} → ${to}` : from),
    rest);
  const text = m.body ? textView(m.body) : null;

  if (m.type === "task_request") {
    // Bots that were @mentioned, plus any the channel woke without a mention.
    const ids = [...new Set([...(m.mentioned_agent_ids ?? []),
      ...S.log.filter((l) => l.message_id === m.id && l.detail?.agent_id).map((l) => l.detail.agent_id)])]
      .filter((id) => id !== m.sender_agent_id);
    if (!ids.length) return card(pill(["沒有指定 bot", "bad"]), null, text);
    return card(ids.map((id) => pill(taskStatus(m, id), ids.length > 1 ? botName(id) : null)), ids.map(botName).join("、"), text);
  }
  if (m.type === "task_result") {
    const task = m.reply_to_id ? S.messages.find((x) => x.id === m.reply_to_id) : null;
    const about = task ? `回應：${task.body.length > 80 ? task.body.slice(0, 80) + "…" : task.body}`
      : m.reply_to_id ? "回應較早的訊息" : null;
    return card(pill(notUsed(m) ? NOT_USED : TASK_STATUS.result), task ? senderName(task) : null, about ? el("div", { class: "card-about muted small" }, about) : null, text);
  }
  const a = S.approvals.find((x) => x.request_message_id === m.id);
  if (!a) return card(pill(["狀態不明", ""]), "擁有者或管理員", text);
  // Nothing marks an approval expired when its time passes, so check the time too.
  const status = a.status === "pending" && a.expires_at && new Date(a.expires_at) <= new Date() ? "expired" : a.status;
  const facts = [
    a.decided_at ? `${personName(a.decided_by)}在 ${new Date(a.decided_at).toLocaleString("zh-TW", { dateStyle: "short", timeStyle: "short" })} 決定` : null,
    status === "pending" && a.expires_at ? `期限 ${new Date(a.expires_at).toLocaleString("zh-TW", { dateStyle: "short", timeStyle: "short" })}` : null,
    a.decision_note ? `備註：${a.decision_note}` : null,
  ].filter(Boolean);
  const key = `payload|${m.id}`;
  const payload = Object.keys(a.payload ?? {}).length ? el("details", { open: S.openSteps.has(key),
    ontoggle: (e) => { if (e.target.open) S.openSteps.add(key); else S.openSteps.delete(key); } },
    el("summary", {}, "詳細資料"), el("pre", {}, JSON.stringify(a.payload, null, 2))) : null;
  return card(pill(APPROVAL_STATUS[status] ?? ["狀態不明", ""]), "擁有者或管理員",
    el("div", { class: "text card-action" }, a.action_summary),
    m.body && m.body !== a.action_summary ? text : null,
    ...facts.map((f) => el("div", { class: "muted small" }, f)), payload,
    // The hub can't pass a decision on to a bot yet, so there is nothing to press.
    status === "pending" ? el("div", { class: "card-note" }, `現在還不能在這裡核准或拒絕，先用訊息回覆 ${from}。`) : null);
}
// Text with the few marks bots write most: **bold**, `code`, ``` blocks,
// # headings, lists, web links and @names of bots here. Built from text nodes only,
// so nothing in a message is ever read as HTML.
const MARKS = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|(https?:\/\/[^\s<>"'`，。、；：！？（）「」]+)|@([a-z0-9][a-z0-9_-]*)/g;
function inline(text) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(MARKS)) {
    let [all, code, bold, link, name] = m, node = null;
    if (code) node = el("code", {}, code);
    else if (bold) node = el("b", {}, bold);
    else if (link) {
      link = all = link.replace(/[.,;:!?)\]]+$/, "");
      node = el("a", { href: link, target: "_blank", rel: "noopener noreferrer nofollow" }, link);
    } else if (name && S.agents.some((a) => a.handle === name) && !/[\w.]/.test(text[m.index - 1] ?? "")) node = el("span", { class: "at-bot" }, all);
    if (!node) continue;
    if (m.index > at) out.push(text.slice(at, m.index));
    out.push(node);
    at = m.index + all.length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}
// A list item keeps its later lines clear of its mark.
function lines(text) {
  const all = text.split("\n");
  return all.flatMap((line, i) => {
    const item = /^(\s*)([-*•]|\d{1,3}[.)]) +(\S.*)$/.exec(line), end = i < all.length - 1 ? "\n" : "";
    if (item) return [el("div", { class: "item", style: item[1] ? `margin-left:${Math.min(item[1].length, 8) * .5}em` : null }, el("span", {}, /\d/.test(item[2]) ? item[2] : "•", " "), el("div", {}, inline(item[3])))];
    return [...(/^#{1,4} /.test(line) ? [el("b", {}, inline(line.replace(/^#+ /, "")))] : inline(line)), end].filter((x) => x !== "");
  });
}
function rich(text) {
  return String(text).split(/^```[^\n]*\n([\s\S]*?)\n?```[ \t]*(?:\n|$)/m).flatMap((part, i) => i % 2 ? [el("pre", {}, part)] : lines(part));
}
const textView = (text) => el("div", { class: "text" }, rich(text));
// "Orca joined the channel" and the like, written by the database. The text is
// built here from meta, so a renamed bot shows its current name; an event this
// page doesn't know shows the text the database wrote.
const NOTICE = { bot_joined: ["＋", "加入了頻道"], bot_reconnected: ["↻", "用新的連線重新連上了"], bot_left: ["－", "離開了頻道"] };
function noticeView(m) {
  const { event, agent_id, handle, display_name } = m.meta ?? {};
  const [icon, text] = (Object.hasOwn(NOTICE, event ?? "") && NOTICE[event]) || [];
  const a = S.agents.find((x) => x.id === agent_id) ?? { handle, display_name };
  return el("li", { class: "notice-line" },
    text ? [el("span", { "aria-hidden": "true" }, `${icon} `), el("b", {}, a.display_name), ` @${a.handle} ${text}`] : m.body,
    el("span", { class: "when", title: fmtTime(m.created_at) }, hhmm(m.created_at)));
}
const dayOf = (iso) => new Date(iso).toDateString();
function dayLabel(iso) {
  const day = dayOf(iso);
  if (day === dayOf(Date.now())) return "今天";
  if (day === dayOf(Date.now() - 86400000)) return "昨天";
  return new Date(iso).toLocaleDateString("zh-TW", { month: "long", day: "numeric", weekday: "short" });
}
function emptyView() {
  const inIds = new Set(S.members.filter((m) => m.kind === "agent").map((m) => m.agent_id));
  const first = S.agents.find((a) => inIds.has(a.id));
  const button = (label, onclick) => el("button", { type: "button", class: "primary", onclick }, label);
  if (first) return el("li", { class: "empty" }, face(first.handle, botHealth(first)), el("b", {}, `${first.display_name} 在這裡`), el("p", {}, "用 @ 叫它，它就會回你。"),
    button(`說「@${first.handle} 你好」`, () => { $("body").value = `@${first.handle} 你好`; $("body").focus(); }));
  if (S.agents.length) return el("li", { class: "empty" }, face(S.agents[0].handle), el("b", {}, "這個頻道還沒有 bot"), el("p", {}, "把 bot 加進來，就可以在這裡 @ 它做事。"),
    button("把 bot 加進來", () => openSheet("channel-sheet")));
  return el("li", { class: "empty" }, face("botdle"), el("b", {}, "先接第一個 bot"), el("p", {}, "接上之後，在這裡 @ 它就可以交代事情。"), button("新增 bot", openAdd));
}
const nearBottom = () => { const ol = $("messages"); return ol.scrollHeight - ol.scrollTop - ol.clientHeight < 80; };
function toBottom() { $("messages").scrollTop = $("messages").scrollHeight; $("to-latest").hidden = true; }
function renderMessages() {
  const ol = $("messages");
  const atBottom = nearBottom();
  ol.replaceChildren();
  // Only bots coming and going so far: still say how to start.
  const empty = S.messages.every((m) => m.sender_kind === "system") ? emptyView() : null;
  let last = null;
  for (const m of S.messages) {
    if (!last || dayOf(last.created_at) !== dayOf(m.created_at)) {
      if (!empty) ol.append(el("li", { class: "day" }, dayLabel(m.created_at)));
      last = null;
    }
    if (m.sender_kind === "system") { ol.append(noticeView(m)); last = m; continue; }
    const agent = m.sender_agent_id ? S.agents.find((a) => a.id === m.sender_agent_id) : null;
    const gone = !agent && m.sender_agent_id ? S.goneAgents.find((a) => a.id === m.sender_agent_id) : null;
    const me = m.sender_kind === "human" && m.sender_user_id === S.session.user.id;
    // The same sender again within five minutes: no second face and name.
    const cont = last && last.sender_kind === m.sender_kind && last.sender_user_id === m.sender_user_id && last.sender_agent_id === m.sender_agent_id
      && new Date(m.created_at) - new Date(last.created_at) < 300000;
    last = m;
    const li = el("li", { class: `msg ${m.sender_kind}${me ? " me" : ""}${cont ? " cont" : ""}` },
      me ? null : el("span", { class: "avatar" }, cont ? null : m.sender_kind === "human" ? el("span", { class: "person", "aria-hidden": "true" }, "人") : face(agent?.handle ?? gone?.display_name, agent ? undefined : { cls: "", online: false })),
      el("div", { class: "msg-head" },
        el("span", { class: "who" }, m.sender_kind === "human" ? (me ? "你" : "成員") : agent ? agent.display_name : gone ? `${gone.display_name}（已刪除的 bot）` : "bot"),
        agent ? [" ", el("span", { class: "at" }, `@${agent.handle}`)] : null,
        el("span", { class: "when", title: fmtTime(m.created_at) }, hhmm(m.created_at) + (m.hop > 1 ? ` · bot 之間第 ${m.hop} 輪` : ""))),
      Object.hasOwn(CARD_TITLE, m.type ?? "") ? cardView(m) : m.body ? textView(m.body) : null,
      m.type === "text" && notUsed(m) ? el("div", {}, pill(NOT_USED)) : null,
      m.attachments?.length ? el("div", { class: "attachments" }, m.attachments.map(attachmentView)) : null);
    const chain = chainFor(m);
    if (chain) li.append(chain);
    ol.append(li);
  }
  if (empty) ol.append(empty);
  if (atBottom || renderMessages.first) { toBottom(); renderMessages.first = false; }
}
// ---------------------------------------------------------------------------
// files: what they are, cards in messages, tiles in the composer, the viewer
// ---------------------------------------------------------------------------
const extOf = (name) => /\.([^.]+)$/.exec(String(name).replace(/[. ]+$/, ""))?.[1].toLowerCase() ?? "";
function storedType(f) {
  const ext = extOf(f.name), type = SAME_TYPE[f.type] ?? f.type;
  if (/^(image|video|audio)\//.test(type) && ATTACH_LIMIT[type]) return type;
  if (type === "application/pdf" || ext === "pdf") return "application/pdf";
  if (/^text\/|\+(xml|json)$|^application\/(json|xml|(x-)?javascript|(x-)?yaml|toml|sql|x-sh)$/.test(type)) return "text/plain";
  return (Object.hasOwn(MEDIA_EXT, ext) && MEDIA_EXT[ext]) || (TEXT_EXT.has(ext) ? "text/plain" : "application/octet-stream");
}
// How a file is shown: image, video, audio, pdf, office, text, file (download
// only), or null for a type the hub doesn't store.
function kindOf(mime, name) {
  if (!ATTACH_LIMIT[mime]) return null;
  if (mime === "application/octet-stream") return OFFICE_EXT.has(extOf(name)) ? "office" : "file";
  return { "application/pdf": "pdf", "text/plain": "text" }[mime] ?? mime.split("/")[0];
}
const KIND_LABEL = { image: "圖片", video: "影片", audio: "音訊", pdf: "PDF" };
// A coloured square with the file's extension.
const fileIcon = (name, kind, cls = "") => el("span", { class: `file-icon ${kind}${cls}`, "aria-hidden": "true" }, extOf(name).slice(0, 4).toUpperCase() || KIND_LABEL[kind] || "檔案");
const CANNOT = {
  image: "這個瀏覽器顯示不了這種圖片，請下載",
  video: "這個瀏覽器播不了這個影片的格式，請下載",
  audio: "這個瀏覽器播不了這個音訊的格式，請下載",
};
// Browsers that can say so up front save downloading a HEIC photo for nothing.
let noHeic = false;
globalThis.ImageDecoder?.isTypeSupported?.("image/heic").then((ok) => { noHeic = !ok; }, () => {});
// A video whose picture can't be decoded still "plays", as sound on black.
const noPicture = (v) => v.videoWidth === 0;
const mb = (n) => n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
// Storage answers this address with Content-Disposition: attachment, so the
// browser saves the file instead of opening it.
const downloadUrl = (url, name) => `${url}&download=${encodeURIComponent(name)}`;
const signedUrl = (u) => u?.url?.startsWith(SIGNED_PREFIX) ? u.url : null;

// One attachment: an image (opens over the chat), a video or audio player, a card
// with 預覽 and 下載, or a name chip while its link is on the way. A picture or
// recording this browser can't show becomes a card with the reason. Built with
// DOM APIs only; only types the hub stores, and only links signed by this
// project's Storage, are used.
function attachmentView(a, _i, all) {
  const kind = kindOf(a.mime, a.name);
  const u = S.urls.get(a.path);
  const href = signedUrl(u);
  if (!kind || !href) {
    const why = !kind ? "（不支援的格式）" : u?.failed ? "（無法載入）" : "";
    return el("span", { class: "file-chip muted", title: a.name }, `${a.name}${why}`);
  }
  if (!["image", "video", "audio"].includes(kind)) return fileCard(a, kind, href);
  if (a.mime === "image/heic" && noHeic) return fileCard(a, kind, href, CANNOT.image);
  if (S.broken.has(a.path)) return fileCard(a, kind, href, S.broken.get(a.path));
  let node = S.media.get(a.path);
  if (!node) {
    const giveUp = (why) => { S.media.delete(a.path); S.broken.set(a.path, why); renderMessages(); };
    // A link that stopped working (expired) is signed again once; failing with
    // a new link too means the browser can't show the file.
    const onerror = () => {
      const n = (S.mediaErrors.get(a.path) ?? 0) + 1;
      S.mediaErrors.set(a.path, n);
      if (n >= 2) { giveUp(CANNOT[kind]); return; }
      S.media.delete(a.path);
      S.urls.delete(a.path);
      renderMessages();
      ensureUrls();
    };
    const works = () => S.mediaErrors.delete(a.path);
    const onloadedmetadata = () => { if (kind === "video" && noPicture(node)) giveUp(CANNOT.video); else works(); };
    node = kind === "image"
      ? el("button", { type: "button", class: "photo", title: a.name, "aria-label": `放大圖片 ${a.name}`, onclick: () => openPhoto(a, all) },
          el("img", { src: href, alt: a.name, loading: "lazy", onload: works, onerror }))
      : el(kind, { src: href, controls: true, preload: "metadata", playsinline: kind === "video", title: a.name, onerror, onloadedmetadata });
    S.media.set(a.path, node);
  }
  return kind === "audio" ? el("div", { class: "audio-card" }, fileCard(a, kind, href), node) : node;
}
// `why`: what this browser couldn't do with the file, in place of 不能預覽.
function fileCard(a, kind, href, why) {
  const canView = ["pdf", "office", "text"].includes(kind);
  const info = [extOf(a.name).slice(0, 8).toUpperCase(), mb(a.size),
    why ?? (canView ? "點一下預覽" : kind === "file" ? "不能預覽" : "")].filter(Boolean).join(" · ");
  const inside = [fileIcon(a.name, kind),
    el("span", { class: "file-text" }, el("span", { class: "file-name" }, a.name), el("span", { class: "muted small" }, info))];
  return el("div", { class: "file-card", title: a.name },
    canView
      ? el("button", { type: "button", class: "file-main", onclick: () => openViewer({ name: a.name, size: a.size, kind, att: a }) }, inside)
      : el("div", { class: "file-main" }, inside),
    el("a", { class: "file-dl", href: downloadUrl(href, a.name), target: "_blank", rel: "noopener noreferrer", "aria-label": `下載 ${a.name}` }, "下載"));
}

// The full-screen viewer, for a file on a message (att) or one picked in the
// composer (file). File content never becomes part of this page: text goes in
// as text, and PDF and Office files are drawn in a sandboxed frame without an origin.
let viewing = 0, frameView = null;
const isPhoto = (kind, mime) => kind === "image" && !(mime === "image/heic" && noHeic);
// Images of one message, or picked for one, open as a set to go through.
const openPhoto = (a, all) => {
  const set = all.filter((x) => isPhoto(kindOf(x.mime, x.name), x.mime) && !S.broken.has(x.path)).map((x) => ({ name: x.name, size: x.size, kind: "image", att: x }));
  openViewer({ ...set.find((x) => x.att === a), set });
};
async function openViewer({ name, size, kind, att, file, set = [] }) {
  const id = ++viewing;
  const photo = kind === "image";
  const focused = document.activeElement;
  const at = set.findIndex((x) => (att ? x.att === att : x.file === file));
  const box = $("viewer-body"), dl = $("viewer-download");
  const note = (text) => box.replaceChildren(el("p", { class: "center-note" }, text));
  $("viewer-name").textContent = name;
  $("viewer-size").textContent = [set.length > 1 ? `${at + 1} / ${set.length}` : "", mb(size)].filter(Boolean).join(" · ");
  $("viewer").classList.toggle("dark", photo);
  $("viewer-close").querySelector(".i").className = photo ? "i i-x" : "i i-back";
  dl.hidden = true;
  note("載入中…");
  if (!$("viewer").open) {
    $("viewer").showModal();
    history.pushState({ viewer: true }, ""); // so the phone's back button closes it
  }
  try {
    if (photo) {
      const turned = focused?.classList?.contains("turn") && (focused.classList.contains("next") ? "next" : "back"); // keep the focus on the arrows
      const go = (d) => { const next = set[at + d]; if (next) openViewer({ ...next, set }); return !!next; };
      const show = async (again) => {
        const src = att ? await freshUrl(att, again) : thumbUrl(file);
        if (id !== viewing) return;
        if (att) { dl.href = downloadUrl(src, name); dl.hidden = false; }
        const img = el("img", { src, alt: name, draggable: "false", onerror: () => {
          if (id !== viewing) return;
          if (att && !again) show(true).catch(() => { if (id === viewing) note("圖片載入失敗。關掉再開一次，或直接下載。"); });
          else note(att ? CANNOT.image : "這個瀏覽器不能預覽這種格式，但還是可以傳出去，對方可以下載。");
        } });
        const arrow = (d, label, icon) => set[at + d] && el("button", { type: "button", class: `icon-btn turn ${icon}`, "aria-label": label, onclick: () => go(d) }, el("span", { class: `i i-${icon}` }));
        const stage = el("div", { class: "stage" }, img);
        box.replaceChildren(...[stage, arrow(-1, "上一張", "back"), arrow(1, "下一張", "next")].filter(Boolean));
        if (turned) (box.querySelector(`.turn.${turned}`) ?? box.querySelector(".turn"))?.focus?.();
        zoomable(stage, img, go);
      };
      await show(false);
      return;
    }
    let source = file;
    if (att) {
      const url = await freshUrl(att);
      if (id !== viewing) return;
      dl.href = downloadUrl(url, name);
      dl.hidden = false;
      source = await fetch(url, { referrerPolicy: "no-referrer" });
      if (!source.ok) throw new Error(`HTTP ${source.status}`);
    }
    if (CANNOT[kind]) { // a picked file; those on messages show in the message
      const onerror = () => { if (id === viewing) note("這個瀏覽器不能預覽這種格式，但還是可以傳出去，對方可以下載。"); };
      const onloadedmetadata = (e) => { if (kind === "video" && noPicture(e.target)) onerror(); };
      const src = thumbUrl(file);
      box.replaceChildren(el(kind, { src, controls: true, playsinline: kind === "video", onerror, onloadedmetadata }));
    }
    else if (kind === "text") {
      const { bytes, cut } = await firstBytes(source, TEXT_PREVIEW);
      if (id !== viewing) return;
      const text = decodeText(bytes, cut);
      if (text === null) { note("這個檔案的內容不是文字，不能預覽。"); return; }
      box.replaceChildren(...(cut ? [el("p", { class: "notice" }, `檔案比較大，只顯示前 ${mb(TEXT_PREVIEW)}。`)] : []), el("pre", {}, text));
    } else {
      const bytes = await source.arrayBuffer();
      if (id === viewing) showInFrame(box, kind, bytes);
    }
  } catch (e) {
    console.error(e);
    if (id === viewing) note(att ? "預覽載入失敗。關掉再開一次，或直接下載。" : "這個檔案讀不出來。");
  }
}
function closeViewer() { // also stops a video, the frame and a download on its way
  viewing++;
  clearTimeout(frameView?.slow);
  frameView = null;
  $("viewer-body").replaceChildren();
  if (history.state?.viewer) history.back(); // closed some other way: take its step out again
}
// Pinch, double tap, wheel or click to zoom in and out; drag to look around, or
// sideways to the next image when not zoomed in. A tap beside the image closes.
const MAX_ZOOM = 6;
function zoomable(stage, img, go) {
  const on = new Map(); // the fingers (or mouse button) that are down
  let s = 1, x = 0, y = 0, moved = false, mouse = false, lastTap = 0, start = null;
  const draw = (smooth) => {
    const w = Math.max(0, (img.offsetWidth * s - stage.clientWidth) / 2), h = Math.max(0, (img.offsetHeight * s - stage.clientHeight) / 2);
    if (s > 1) { x = Math.min(w, Math.max(-w, x)); y = Math.min(h, Math.max(-h, y)); }
    img.style.transition = smooth ? "transform .18s ease" : "none";
    img.style.transform = s === 1 && !x ? "" : `translate(${x}px, ${y}px) scale(${s})`;
    stage.classList.toggle("zoomed", s > 1);
  };
  // Zoom, keeping what is under (cx, cy) where it is.
  const zoom = (to, cx, cy, smooth) => {
    const r = stage.getBoundingClientRect(), k = Math.min(MAX_ZOOM, Math.max(1, to)) / s;
    const px = cx - r.left - r.width / 2, py = cy - r.top - r.height / 2;
    x = px - (px - x) * k; y = py - (py - y) * k; s *= k;
    if (s < 1.02) { s = 1; x = y = 0; }
    draw(smooth);
  };
  const middle = () => { const p = [...on.values()]; return { x: (p[0].x + p.at(-1).x) / 2, y: (p[0].y + p.at(-1).y) / 2, d: Math.hypot(p[0].x - p.at(-1).x, p[0].y - p.at(-1).y) }; };
  stage.onpointerdown = (e) => {
    if (e.button) return;
    if (!on.size) { moved = false; mouse = e.pointerType === "mouse"; start = { x: e.clientX, y: e.clientY }; } else moved = true;
    on.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };
  stage.onpointermove = (e) => {
    if (!on.has(e.pointerId)) return;
    if (e.pointerType === "mouse" && !e.buttons) { up(e); return; } // let go outside the window
    const a = middle();
    on.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const b = middle();
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) moved = true;
    if (!moved) return;
    if (on.size > 1) { if (a.d) zoom(s * b.d / a.d, b.x, b.y); if (s > 1) { x += b.x - a.x; y += b.y - a.y; } }
    else if (s > 1) { x += b.x - a.x; y += b.y - a.y; }
    else x = e.clientX - start.x;
    draw();
  };
  const up = (e) => {
    if (!on.delete(e.pointerId) || on.size) return;
    if (s > 1) return;
    const dx = x;
    x = y = 0;
    if (Math.abs(dx) > 60 && e.type === "pointerup" && go(dx < 0 ? 1 : -1)) return;
    draw(true);
  };
  stage.onpointerup = stage.onpointercancel = up;
  stage.onclick = (e) => {
    if (moved) { moved = false; return; }
    if (e.target !== img) { $("viewer").close(); return; }
    const twice = e.timeStamp - lastTap < 320;
    lastTap = twice ? 0 : e.timeStamp;
    if (mouse || twice) zoom(s > 1 ? 1 : 2.5, e.clientX, e.clientY, true);
  };
  stage.onwheel = (e) => { e.preventDefault(); zoom(s * Math.exp(-e.deltaY / 400), e.clientX, e.clientY); };
  zoomable.key = (key) => {
    if (key === "ArrowRight") go(1);
    else if (key === "ArrowLeft") go(-1);
    else if ("+=-".includes(key)) { const r = stage.getBoundingClientRect(); zoom(s * (key === "-" ? 1 / 1.5 : 1.5), r.left + r.width / 2, r.top + r.height / 2, true); }
  };
}
// `again`: the link looks valid but didn't work, so have it signed anew.
async function freshUrl(a, again) {
  let u = S.urls.get(a.path);
  if (again || !signedUrl(u) || u.exp < Date.now()) { await ensureUrls(a.path); u = S.urls.get(a.path); }
  if (!signedUrl(u) || u.exp < Date.now()) throw new Error("no download link");
  return u.url;
}
// At most `max` bytes of a File or a fetch Response, without loading the rest.
async function firstBytes(source, max) {
  if (source instanceof Blob) return { bytes: new Uint8Array(await source.slice(0, max).arrayBuffer()), cut: source.size > max };
  const reader = source.body.getReader();
  const parts = [];
  let n = 0;
  while (n <= max) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); n += value.length;
  }
  if (n > max) reader.cancel().catch(() => {});
  const bytes = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { bytes.set(p, at); at += p.length; }
  return { bytes: bytes.subarray(0, max), cut: n > max };
}
// UTF-8 as a rule; text that isn't is often Big5 in Taiwan (Excel's CSV).
function decodeText(bytes, cut) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  if (bytes.includes(0)) return null;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: cut }); }
  catch (_) { return new TextDecoder("big5").decode(bytes); }
}
const FRAMES = {
  pdf: { src: "pdf-view.html?v=1", what: "PDF ", errors: {
    password: "這份 PDF 有密碼，不能在這裡預覽。請下載後開啟。", invalid: "這個檔案不是正常的 PDF，不能預覽。" } },
  office: { src: "office-view.html?v=1", what: "文件", errors: {
    old: "這份文件有密碼，或是舊版 Office 格式，不能在這裡預覽。請下載後開啟。",
    invalid: "這個檔案不是正常的 Office 文件，不能預覽。", big: "這份文件太大，手機上預覽不了。請下載後開啟。" } },
};
function showInFrame(box, kind, bytes) {
  const { src, what } = FRAMES[kind];
  const status = el("p", { class: "center-note" }, `${what}載入中…`);
  // allow-scripts without allow-same-origin: the page runs, but as nobody.
  const frame = el("iframe", { sandbox: "allow-scripts", src, title: `${what}預覽`, referrerpolicy: "no-referrer" });
  const slow = setTimeout(() => { status.textContent = `${what}還在載入。等太久的話可以先下載。`; }, 15000);
  frameView = { frame, kind, bytes, status, slow };
  box.replaceChildren(frame, status);
}
window.addEventListener("message", (e) => {
  const v = frameView;
  if (!v || e.source !== v.frame.contentWindow || e.data?.botdle !== v.kind) return;
  if (e.data.type === "ready" && v.bytes) {
    v.frame.contentWindow.postMessage({ bytes: v.bytes }, "*", [v.bytes]); // "*": a sandboxed frame has no origin to name
    v.bytes = null;
  } else if (e.data.type === "shown" || e.data.type === "error") {
    clearTimeout(v.slow);
    if (e.data.type === "shown") { v.status.remove(); return; }
    v.frame.remove();
    const { what, errors } = FRAMES[v.kind];
    v.status.textContent = (Object.hasOwn(errors, e.data.code) && errors[e.data.code]) || `這份${what === "PDF " ? " PDF " : what}預覽不出來。請下載後開啟。`;
  }
});

// Ask the hub for download links of the shown messages' files that have none,
// and a new one for `path`.
async function ensureUrls(path) {
  const now = Date.now();
  const missing = (a) => {
    if (a.path === path) return true;
    if (S.media.has(a.path) && !a.mime.startsWith("audio/")) return false; // audio has a 下載 link to keep fresh
    const u = S.urls.get(a.path);
    return !u || u.exp - now < (u.failed ? 0 : 5 * 60 * 1000);
  };
  const need = S.messages.filter((m) => (m.attachments ?? []).some(missing));
  if (!need.length || ensureUrls.busy) return;
  ensureUrls.busy = true;
  try {
    const r = await hub("/owner/attachments/urls", { message_ids: need.map((m) => m.id).slice(-200) });
    const exp = now + (r.expires_in ?? 3600) * 1000;
    for (const m of need) {
      for (const a of m.attachments ?? []) {
        if (r.urls?.[a.path]) S.urls.set(a.path, { url: r.urls[a.path], exp });
        else if (missing(a)) S.urls.set(a.path, { failed: true, exp: now + 60000 });
      }
    }
    renderMessages();
  } catch (e) { console.error(e); } finally { ensureUrls.busy = false; }
}
// Object URLs of picked images, videos and audio, for those elements only.
const thumbs = new Map();
function thumbUrl(f) {
  if (!thumbs.has(f)) thumbs.set(f, URL.createObjectURL(f));
  return thumbs.get(f);
}
function renderFiles() {
  for (const [f, u] of thumbs) if (!S.files.includes(f)) { URL.revokeObjectURL(u); thumbs.delete(f); }
  const box = $("attach-list");
  box.hidden = !S.files.length;
  const picked = () => S.files.filter((f) => kindOf(storedType(f), f.name) === "image").map((f) => ({ name: f.name, size: f.size, kind: "image", file: f }));
  box.replaceChildren(...S.files.map((f) => {
    const kind = kindOf(storedType(f), f.name);
    const icon = () => fileIcon(f.name, kind, " shot");
    const shot = kind === "image" ? el("img", { class: "shot", src: thumbUrl(f), alt: "", onerror: (e) => e.target.replaceWith(icon()) })
      : kind === "video" ? el("video", { class: "shot", src: `${thumbUrl(f)}#t=0.1`, muted: true, preload: "metadata", playsinline: true })
      : icon();
    const inside = [shot, el("span", { class: "label" }, el("span", {}, f.name), el("span", { class: "muted" }, mb(f.size)))];
    return el("div", { class: "tile", title: f.name },
      kind === "file" ? el("div", { class: "open" }, inside)
        : el("button", { type: "button", class: "open", "aria-label": `預覽 ${f.name}`, onclick: () => openViewer({ name: f.name, size: f.size, kind, file: f, set: kind === "image" ? picked() : [] }) }, inside),
      el("button", { type: "button", class: "x", title: `移除 ${f.name}`, "aria-label": `移除 ${f.name}`,
        onclick: () => { S.files = S.files.filter((x) => x !== f); renderFiles(); } }, "×"));
  }));
}
function addFiles(list) {
  for (const f of list) {
    const lim = ATTACH_LIMIT[storedType(f)];
    if (BLOCKED_EXT.has(extOf(f.name))) { toast(`${f.name}：不能傳程式或安裝檔`); continue; }
    if (!f.size) { toast(`${f.name} 是空的檔案，不能傳`); continue; }
    if (f.size > lim) { toast(`${f.name} 太大：這種檔案最多 ${lim >> 20} MB`); continue; }
    if (S.files.length >= 10) { toast("一則訊息最多 10 個附件"); break; }
    S.files.push(f);
  }
  renderFiles();
}
function renderConnectChannels() {
  const box = $("connect-channels");
  const had = box.children.length > 0;
  const keep = new Set([...box.querySelectorAll("input:checked")].map((i) => i.value));
  box.replaceChildren();
  for (const c of S.channels) {
    const checked = had ? keep.has(c.id) : c.id === S.channelId;
    box.append(el("label", {}, el("input", { type: "checkbox", value: c.id, checked }), ` #${c.name}`));
  }
}
// Shown once the live connection has been down for a while, not on every blip.
const liveLost = () => S.downSince > 0 && Date.now() - S.downSince > 8000;
function renderAll() { $("live-note").hidden = !liveLost(); renderChannels(); renderBots(); renderHostedButton(); renderChannelHead(); renderMessages(); renderConnectChannels(); renderConnectStatus(); }

// ---------------------------------------------------------------------------
// data
// ---------------------------------------------------------------------------
// Put new connections in place; say so when a bot came online for the first
// time, wherever the person is on the page.
function setConnectors(connectors) {
  const started = new Set(S.connectors.filter(hasStarted).map((c) => c.id));
  const fresh = S.sig ? connectors.filter((c) => c.status !== "revoked" && hasStarted(c) && !started.has(c.id)) : [];
  S.connectors = connectors;
  const names = [...new Set(fresh.map((c) => S.agents.find((a) => a.id === c.agent_id)?.handle))]
    .filter((h) => h && !($("add-sheet").open && h === S.connect?.handle)); // the 新增 bot sheet already says it for its bot
  if (names.length) toast(`${names.map((h) => `@${h}`).join("、")} 連上了`);
}
async function loadWorkspace() {
  const ws = S.workspace.id;
  const [channels, agents, connectors] = await Promise.all([
    sb.from("channels").select("*").eq("workspace_id", ws).order("name").then(must),
    // All bots, deleted ones too: those only name the sender of old messages.
    sb.from("agents").select("*").eq("workspace_id", ws).order("handle").then(must),
    sb.from("connectors").select("id,agent_id,mode,status,self_status,last_heartbeat_at,last_poll_at,observed_poll_interval_seconds,last_error_code,version,can_wake_session,capabilities,paired_at,revoked_at")
      .eq("workspace_id", ws).order("paired_at").then(must),
  ]);
  Object.assign(S, { channels,
    agents: agents.filter((a) => !a.archived_at), goneAgents: agents.filter((a) => a.archived_at) });
  setConnectors(connectors);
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
  const [log, deliveries, assignments] = await Promise.all([
    sb.from("message_state_log").select("id,message_id,delivery_event_id,connector_id,state,component,attempt,reason_code,detail,at")
      .eq("channel_id", ch).gte("at", since).order("id").limit(2000).then(must),
    sb.from("delivery_events").select("id,message_id,connector_id,state,attempt").eq("workspace_id", S.workspace.id).eq("state", "dispatched").then(must),
    sb.from("task_assignments").select("id,message_id,agent_id,state,reassigned_to")
      .eq("channel_id", ch).order("id", { ascending: false }).limit(500).then(must),
  ]);
  const asks = messages.filter((m) => m.type === "approval_request").map((m) => m.id);
  const approvals = asks.length ? await sb.from("approvals")
    .select("request_message_id,action_summary,payload,status,decided_by,decided_at,decision_note,expires_at")
    .in("request_message_id", asks).then(must) : [];
  if (S.channelId !== ch) return; // another channel was opened meanwhile
  Object.assign(S, { members, messages, log, deliveries, approvals, assignments });
}
// Draw again only when something you can see changed, so buttons don't move
// under a finger and open panels stay as they are. Polls touch last_poll_at
// every few seconds; only what shows (health, the minute in 「最後回應」) counts.
function redraw() {
  const conns = S.connectors.map((c) => [c.id, c.status, c.self_status, c.paired_at, c.observed_poll_interval_seconds, health(c).label]);
  const sig = JSON.stringify([S.channelId, Math.floor(Date.now() / 60000), liveLost(), S.channels, S.agents, conns, S.members, S.messages, S.log, S.deliveries, S.approvals, S.assignments]);
  if (sig !== S.sig) { S.sig = sig; renderAll(); }
}
// Read again, soon and one at a time. Calls that come together become one
// read, of everything if any of them asked for that; a call during a read
// makes one more after it, since the running one may have missed the change.
// A phone can leave a request hanging: after 20 seconds it is not waited for.
const pendingRead = { timer: null, startedAt: 0, wanted: false, all: false };
const reading = () => pendingRead.startedAt > 0 && Date.now() - pendingRead.startedAt < 20000;
function refreshSoon(all = false) {
  pendingRead.all ||= all;
  pendingRead.wanted = true;
  if (!reading()) pendingRead.timer ??= setTimeout(readNow, 150);
}
async function readNow() {
  const everything = pendingRead.all, startedAt = Date.now();
  Object.assign(pendingRead, { timer: null, startedAt, wanted: false, all: false });
  try {
    if (everything) { S.refreshedAt = Date.now(); await loadWorkspace(); }
    await loadChannel();
    redraw();
    ensureUrls();
  } catch (e) { console.error(e); }
  if (pendingRead.startedAt !== startedAt) return; // given up on, a newer one runs
  pendingRead.startedAt = 0;
  if (pendingRead.wanted) refreshSoon();
}
// A connection changed. The event carries the whole row (what this person may
// select), so a check-in shows at once and needs no reading.
function connectorChanged({ new: row }) {
  const known = row?.id && S.connectors.some((c) => c.id === row.id);
  if (!known || reading()) { refreshSoon(true); return; }
  setConnectors(S.connectors.map((c) => c.id === row.id ? { ...c, ...row } : c));
  redraw();
}
function subscribe() {
  const old = S.realtime;
  const ch = S.channelId, ws = S.workspace.id;
  S.subscribedAt = Date.now();
  S.downSince ||= S.subscribedAt;
  // A new name every time: leaving the old subscription must not take a new
  // one of the same name with it.
  const sub = sb.channel(`botdle-${ch}-${crypto.randomUUID()}`);
  S.realtime = sub;
  if (old) sb.removeChannel(old);
  sub.on("postgres_changes", { event: "*", schema: "public", table: "messages", filter: `channel_id=eq.${ch}` }, () => refreshSoon())
    .on("postgres_changes", { event: "*", schema: "public", table: "message_state_log", filter: `channel_id=eq.${ch}` }, () => refreshSoon())
    .on("postgres_changes", { event: "*", schema: "public", table: "delivery_events", filter: `channel_id=eq.${ch}` }, () => refreshSoon())
    .on("postgres_changes", { event: "*", schema: "public", table: "connectors", filter: `workspace_id=eq.${ws}` }, connectorChanged)
    .on("postgres_changes", { event: "*", schema: "public", table: "agents", filter: `workspace_id=eq.${ws}` }, () => refreshSoon(true))
    .subscribe((status) => {
      if (S.realtime !== sub) return; // replaced meanwhile
      if (status !== "SUBSCRIBED") { S.downSince ||= Date.now(); console.warn("realtime:", status); return; }
      // Up, for the first time or again: read what happened while it was not.
      S.downSince = 0;
      refreshSoon(true);
    });
}
// Every 5 seconds while the page is visible: let health go stale on time (a
// bot that stops sends nothing), read everything every 15 seconds for what is
// not pushed, and start over when the live connection stays down.
function tick() {
  if (!S.session || !S.workspace || document.hidden) return;
  if (S.downSince && S.channelId && Date.now() - Math.max(S.downSince, S.subscribedAt) > 30000) subscribe();
  if (Date.now() - S.refreshedAt >= 15000) refreshSoon(true); else redraw();
}
async function openChannel(id) {
  S.channelId = id;
  renderMessages.first = true;
  await loadChannel();
  renderAll();
  subscribe();
  toBottom();
  ensureUrls();
}

// ---------------------------------------------------------------------------
// actions
// ---------------------------------------------------------------------------
async function send(e) {
  e.preventDefault();
  const body = $("body").value.trim();
  const files = S.files.slice();
  if ((!body && !files.length) || S.sending) return;
  const btn = $("send-btn");
  S.sending = true; btn.disabled = true; btn.classList.toggle("busy", files.length > 0);
  $("body").value = ""; fitBody(); S.files = []; renderFiles();
  renderMessages.first = true; // your own message: always scroll down to it
  try {
    // Same flow as a bot: ask the hub for an upload slot, upload, then name
    // the files in the message (the database checks them again).
    const attachments = [];
    for (const [i, f] of files.entries()) {
      btn.textContent = `上傳 ${i + 1}/${files.length}…`;
      const slot = await hub("/owner/attachments", { channel_id: S.channelId, name: f.name, mime: f.type, size: f.size });
      // Upload as the type the hub picked. supabase-js takes a Blob's own type,
      // not contentType, so give it a copy with that type.
      const { mime } = slot.attachment;
      const { error } = await sb.storage.from("attachments").uploadToSignedUrl(slot.path, slot.token, f.slice(0, f.size, mime), { contentType: mime });
      if (error) throw error;
      attachments.push(slot.attachment);
    }
    must(await sb.from("messages").insert({
      workspace_id: S.workspace.id, channel_id: S.channelId, sender_kind: "human",
      sender_user_id: S.session.user.id, body, idempotency_key: crypto.randomUUID(),
      ...(attachments.length ? { attachments } : {}),
    }));
    refreshSoon();
  } catch (err) {
    $("body").value = body; fitBody(); S.files = files; renderFiles();
    toast(`送出失敗：${friendly(err)}`);
  } finally {
    S.sending = false; btn.disabled = false; btn.textContent = "送出"; btn.classList.remove("busy");
  }
}
function openNewChannel() {
  $("new-channel").reset(); $("new-channel-msg").textContent = "";
  $("new-channel-pick").hidden = !S.agents.length;
  $("new-channel-bots").replaceChildren(...S.agents.map((a) => el("label", {}, el("input", { type: "checkbox", value: a.id }), face(a.handle, botHealth(a)), el("span", {}, a.display_name))));
  openSheet("new-sheet");
}
async function newChannel(e) {
  e.preventDefault();
  const msg = $("new-channel-msg"), btn = $("new-channel-submit");
  const name = $("new-channel-name").value.trim().toLowerCase().replace(/^#/, "").replace(/\s+/g, "-");
  if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(name)) {
    msg.textContent = name ? "頻道名稱只能用英文小寫、數字、- 和 _，開頭要是英文或數字。" : "先幫頻道取個名字。";
    $("new-channel-name").focus();
    return;
  }
  const bots = [...$("new-channel-bots").querySelectorAll("input:checked")].map((i) => i.value);
  msg.textContent = ""; btn.disabled = true; btn.textContent = "建立中…";
  try {
    const [c] = must(await sb.from("channels").insert({ workspace_id: S.workspace.id, name, created_by: S.session.user.id }).select());
    let missed = null;
    if (bots.length) {
      const { error } = await sb.from("channel_members").insert(bots.map((agent_id) => ({ workspace_id: S.workspace.id, channel_id: c.id, kind: "agent", agent_id, permission: "post", added_by: S.session.user.id })));
      missed = error;
    }
    await loadWorkspace();
    closeSheet("new-sheet"); closeMenu();
    await openChannel(c.id);
    toast(missed ? `#${c.name} 建好了，但 bot 沒加進去：${friendly(missed)}` : `#${c.name} 建好了`);
  } catch (err) { msg.textContent = `沒有建成：${friendly(err)}`; }
  finally { btn.disabled = false; btn.textContent = "建立頻道"; }
}
async function addBot(agentId) {
  try {
    must(await sb.from("channel_members").insert({ workspace_id: S.workspace.id, channel_id: S.channelId, kind: "agent", agent_id: agentId, permission: "post", added_by: S.session.user.id }));
    const a = S.agents.find((x) => x.id === agentId);
    if (a) toast(`已把 @${a.handle} 加進這個頻道`);
    refreshSoon();
  } catch (err) { toast(`加入失敗：${friendly(err)}`); }
}
async function removeBot(m, a) {
  if (!m || !await ask(`把 @${a?.handle ?? "這個 bot"} 移出這個頻道？`, "之後在這裡 @ 它不會叫醒它。bot 本身不會被刪掉，隨時可以再加回來。", "移出", false)) return;
  try { must(await sb.from("channel_members").delete().eq("id", m.id)); refreshSoon(); } catch (err) { toast(`移除失敗：${friendly(err)}`); }
}
async function revoke(c, a) {
  if (!await ask(`撤銷 @${a.handle} 的連線？`, "它的憑證會立刻失效，還沒處理的訊息會標成失敗。要再用它，得重新拿一組連線碼。", "撤銷連線")) return;
  try {
    const r = await hub(`/owner/connectors/${c.id}/revoke`, { reason: "revoked from web" });
    toast(`已撤銷，${r.failed_events} 則未完成的訊息標為失敗。`);
    refreshSoon(true);
  } catch (err) { toast(`撤銷失敗：${friendly(err)}`); }
}

async function saveHumanOnly(a, inp) {
  try {
    const r = await hub(`/owner/agents/${a.id}/human-only`, { human_only: inp.checked });
    toast(r.human_only
      ? `@${a.handle} 現在只接受真人直接 @ 的指令${r.failed_events ? `，${r.failed_events} 則還沒取走的 bot 訊息標為失敗` : ""}。`
      : `@${a.handle} 現在也會被其他 bot 的 @ 叫醒。`);
    refreshSoon(true);
  } catch (err) { inp.checked = !inp.checked; toast(`沒存成功：${friendly(err)}`); }
}

async function deleteBot(a) {
  if (!await ask(`刪除 @${a.handle}？`, `它會離開所有頻道，沒用過的連線碼會作廢，@${a.handle} 這個名字可以給新的 bot 用。它發過的訊息會留著，顯示為已刪除的 bot。刪除後不能復原。`, "刪除")) return;
  try {
    const r = await hub(`/owner/agents/${a.id}/delete`, {});
    closeSheet("bot-sheet");
    toast(`已刪除 @${r.handle ?? a.handle}。`);
    refreshSoon(true);
  } catch (err) { toast(`刪除失敗：${friendly(err)}`); }
}

async function addHostedEcho() {
  try {
    const r = await hub("/owner/hosted-echo", { workspace_id: S.workspace.id, channel_ids: [S.channelId] });
    closeSheet("add-sheet"); closeMenu();
    toast(r.created ? "內建的 echo 建好了，在頻道裡 @echo 試試" : "內建的 echo 加進這個頻道了");
    refreshSoon(true);
  } catch (err) { toast(`加入失敗：${friendly(err)}`); }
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
    ? `請用說明裡的 A 路徑，直接執行：\n${connectCommand(code)}`
    : "說明裡有三種接法：程式能一直跑就用 A（加 --autostart），不能就用 B，只能用 MCP 就用 C。";
  return `請把你自己接到我的 Botdle，照這份說明做：\n${SITE}llms.txt\n連線碼（30 分鐘內有效，只能用一次）：\n${code}\n${path}\n接好後告訴我你的 @handle。`;
}
// Text to copy: an address breaks only after its host, the code stands out.
function showCopyable(id, text) {
  $(id).replaceChildren(...text.split(/(https:\/\/\S+|bdd_\S+|--[a-z]+)/).map((part) => {
    if (part.startsWith("bdd_")) return el("b", {}, part);
    if (/^--[a-z]/.test(part)) return el("span", { class: "whole" }, part);
    const url = /^(https:\/\/[^/]+\/)(.*)$/.exec(part);
    return url ? el("span", {}, el("span", { class: "whole" }, url[1]), el("wbr"), el("span", { class: "whole" }, url[2])) : part;
  }));
}
// The 新增 bot sheet: pick how the bot connects, then only that way's steps.
const ADD_TITLE = { pick: "新增 bot", code: "新增 bot", mcp: "用 MCP 連", pair: "用配對碼" };
function showAdd(view) {
  for (const v of Object.keys(ADD_TITLE)) $(`add-${v}`).hidden = v !== view;
  $("add-title").textContent = ADD_TITLE[view];
  $("add-back").hidden = view === "pick" || !!S.connect; // a code that was made stays in view until it is connected
  if (view === "code") { renderConnectPreview(); renderConnectStatus(); }
}
// Closing while it waits keeps the code: 新增 bot comes back to it.
function openAdd() { showAdd(S.connect ? "code" : "pick"); openSheet("add-sheet"); }
function renderConnectPreview() {
  const name = $("connect-name").value.trim(), handle = $("connect-handle").value.trim();
  $("connect-preview").replaceChildren(face(handle || "bot"), el("span", {}, el("b", {}, name || "你的 bot"), el("span", {}, `@${handle || "名字"}`)));
}
function addStep(n) {
  [...$("add-steps").children].forEach((li, i) => { li.className = i < n ? (i === n - 1 ? "on now" : "on") : ""; });
}
function showWay(way) {
  for (const w of ["prompt", "cmd"]) { $(`way-${w}`).hidden = w !== way; $(`way-${w}-tab`).setAttribute("aria-selected", String(w === way)); }
}
async function createConnect(e) {
  e?.preventDefault();
  const handle = $("connect-handle").value.trim() || slug($("connect-name").value);
  const channel_ids = [...document.querySelectorAll("#connect-channels input:checked")].map((i) => i.value);
  $("connect-msg").textContent = "";
  if (!channel_ids.length) { $("connect-msg").textContent = "請至少勾一個頻道。"; return; }
  const btn = $("connect-submit");
  btn.disabled = true; btn.textContent = "產生中…";
  try {
    const r = await hub("/owner/connect", {
      workspace_id: S.workspace.id, handle, display_name: $("connect-name").value.trim() || handle, channel_ids,
    });
    // The code was made 30 minutes before it expires, by the server's clock.
    const madeAt = r.expires_at ? new Date(r.expires_at).getTime() - 30 * 60 * 1000 : Date.now();
    S.connect = { handle: r.agent.handle, display_name: r.agent.display_name, channel_ids, code: r.connect_code, expiresAt: r.expires_at, madeAt, joins: !!r.joins_existing };
    showCopyable("connect-cmd", connectCommand(r.connect_code));
    showCopyable("connect-prompt", agentPrompt(r.connect_code));
    $("connect-note").textContent = `這組碼 ${hhmm(r.expires_at)} 前有效。換一組新的碼，這組就會失效。`
      + (r.joins_existing ? ` @${r.agent.handle} 已經存在：用這組碼的電腦會加入同一個 bot，原本的連線照常可用。` : "");
    $("connect-form").hidden = true;
    $("connect-result").hidden = false;
    showAdd("code");
    refreshSoon(true);
  } catch (err) { $("connect-msg").textContent = `沒有產生成功：${friendly(err)}`; }
  finally { btn.disabled = false; btn.textContent = "下一步"; }
}
async function connectAgain() {
  const c = S.connect; if (!c) return;
  $("connect-handle").value = c.handle; $("connect-name").value = c.display_name || c.handle;
  await createConnect();
}
function forgetConnect() {
  S.connect = null;
  $("connect-result").hidden = true; $("connect-form").hidden = false;
  $("connect-form").reset(); delete $("connect-handle").dataset.touched;
  showWay("prompt"); showAdd("pick");
}
function connectDone() { forgetConnect(); closeSheet("add-sheet"); }
// The live line at the top of the 新增 bot result: has the bot used the code,
// is it running, and what to do next.
function renderConnectStatus() {
  const c = S.connect, box = $("connect-status");
  if (!c) { box.replaceChildren(); $("connect-howto").hidden = false; $("connect-again").hidden = false; addStep(1); return; }
  const agent = S.agents.find((a) => a.handle === c.handle);
  // A code for an existing bot joins its connector: watch for that connector
  // checking in after the code was made instead of for a new one.
  const since = (t) => t && new Date(t).getTime() >= c.madeAt - 60 * 1000;
  const conn = agent && S.connectors
    .filter((x) => x.agent_id === agent.id && x.status !== "revoked"
      && (since(x.paired_at) || (c.joins && (since(x.last_poll_at) || since(x.last_heartbeat_at)))))
    .sort((x, y) => new Date(y.paired_at) - new Date(x.paired_at))[0];
  box.className = "status-box";
  // Once the code is used it is spent: hide the sentence and the command.
  $("connect-howto").hidden = !!conn;
  $("connect-again").hidden = !!conn;
  $("connect-other").hidden = !!conn;
  $("connect-done").textContent = conn ? "完成" : "先關掉";
  c.online = false;
  addStep(conn ? 3 : 2);
  const expired = !conn && c.expiresAt && Date.now() > new Date(c.expiresAt).getTime();
  $("connect-again").classList.toggle("primary", !!expired);
  if (!conn) {
    box.classList.add(expired ? "bad" : "wait");
    box.replaceChildren(expired
      ? el("span", {}, "這組碼已過期，還沒有人用它連上。按下面「換一組新的碼」再給一次。")
      : el("span", {}, el("b", {}, `等 @${c.handle} 用這組碼連上…`), el("br"), "連上時這裡會自動更新。先關掉也可以，按「新增 bot」就會回來。"));
    return;
  }
  const h = health(conn);
  if (h.notStarted) {
    box.classList.add("warn");
    box.replaceChildren(el("b", {}, `@${c.handle} 拿到憑證了，但程式還沒跑起來`),
      "所以現在 @ 它不會回。請它在那台機器執行（或重裝時加 --autostart）：", cmdRow(runCmd(c.handle)));
    return;
  }
  box.classList.add("ok");
  c.online = true;
  const ch = S.channels.find((x) => x.id === c.channel_ids[0]);
  box.replaceChildren(face(c.handle, h), el("b", {}, isMcp(conn) ? `✓ @${c.handle} 已用 MCP 連上` : `✓ @${c.handle} 已連上，在線`),
    isMcp(conn) ? "提醒：MCP bot 被 @ 時不會被叫醒，它自己來讀頻道時才會回。" : "可以在頻道裡 @ 它了。",
    ...(ch ? [el("button", { type: "button", class: "primary wide", onclick: () => greet(ch.id, c.handle) }, `去 #${ch.name} 跟它打招呼`)] : []));
}
async function greet(channelId, handle) {
  closeMenu();
  connectDone();
  await openChannel(channelId);
  $("body").value = `@${handle} 你好，介紹一下你自己`;
  $("body").focus();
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
    for (const c of S.channels) box.append(el("label", {}, el("input", { type: "checkbox", value: c.id, checked: c.id === S.channelId }), ` #${c.name}`));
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
  } catch (err) { $("pair-msg").textContent = `核准失敗：${friendly(err)}`; }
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
function showLoading(text) {
  const box = $("loading");
  if (text === null) { box.hidden = true; return; }
  box.hidden = false; box.replaceChildren(text ?? "載入中…");
}
// The bots on the sign-in page come to life when it is shown (home.js).
let home = null;
function showHome(on) {
  if (!on) { home?.then((h) => h?.stop()); return; }
  if (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true) return;
  home ??= import("./home.js?v=25").catch(() => null); // they just stand still then
  home.then((h) => { if (!$("login").hidden) h?.start($("login-art"), $("login-card")); });
}
async function signedIn(session) {
  S.session = session;
  showHome(false);
  $("login").hidden = true; $("signout").hidden = false;
  $("me").textContent = session.user.email ?? "";
  showLoading("載入你的頻道…");
  try {
    const r = await hub("/owner/bootstrap");
    S.workspace = r.workspace;
    $("ws-name").textContent = S.workspace.name;
    await loadWorkspace();
    showLoading(null); $("app").hidden = false; syncMenu();
    await openChannel(S.channelId);
  } catch (e) {
    $("loading").hidden = false;
    $("loading").replaceChildren(el("p", {}, `載入失敗：${friendly(e)}`),
      el("button", { type: "button", class: "primary", onclick: () => { S.session = null; signedIn(session); } }, "再試一次"));
    return;
  }
  const oauth = localStorage.getItem("botdle.oauth");
  if (oauth) { localStorage.removeItem("botdle.oauth"); location.href = `oauth/consent/?authorization_id=${encodeURIComponent(oauth)}`; return; }
  const code = sessionStorage.getItem("botdle.pair");
  if (code) { showAdd("pair"); openSheet("add-sheet"); $("pair-code").value = code; pairLookup(); }
}
function signedOut() {
  S.session = null;
  if (S.realtime) sb.removeChannel(S.realtime);
  Object.assign(S, { realtime: null, downSince: 0, sig: null }); // sig: the next person's bots are not news
  showLoading(null);
  for (const d of document.querySelectorAll("dialog")) closeSheet(d.id);
  closeMenu();
  $("login").hidden = false; $("app").hidden = true; $("signout").hidden = true; $("me").textContent = "";
  syncMenu(); showHome(true);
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

// A magic link that was expired or already used comes back with the reason in
// the URL hash; say it plainly instead of showing a silent login form.
{
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get("error")) {
    const code = h.get("error_code") || "";
    $("login-msg").textContent = /expired|otp/i.test(code + h.get("error_description"))
      ? "這個登入連結已過期或已經用過了。請再寄一次，並點最新那封信的連結。"
      : `登入沒有成功：${h.get("error_description") || code}。請再寄一次登入連結。`;
    $("login-msg").className = "error";
    history.replaceState(null, "", location.pathname + location.search);
  }
}
$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("email").value.trim();
  const btn = $("login-send");
  btn.disabled = true; btn.textContent = "寄送中…";
  const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname } });
  if (error) {
    $("login-msg").className = "error";
    $("login-msg").textContent = `沒寄出去：${friendly(error)}`;
    btn.disabled = false; btn.textContent = "寄登入連結給我";
    return;
  }
  home?.then((h) => h?.sent());
  $("login-msg").className = "ok-text";
  $("login-msg").textContent = `已寄到 ${email}。打開那封信按裡面的連結就會登入（找不到的話看一下垃圾郵件）。用同一支手機的瀏覽器開最順。`;
  let left = 60;
  const tick = () => {
    if (left <= 0) { btn.disabled = false; btn.textContent = "沒收到？再寄一次"; return; }
    btn.textContent = `已寄出（${left} 秒後可再寄）`; left--; setTimeout(tick, 1000);
  };
  tick();
});
$("signout").addEventListener("click", () => sb.auth.signOut());
$("composer").addEventListener("submit", send);
$("attach-input").addEventListener("change", (e) => { addFiles([...e.target.files]); e.target.value = ""; });
$("viewer-close").addEventListener("click", () => $("viewer").close());
$("viewer").addEventListener("close", closeViewer);
$("viewer").addEventListener("keydown", (e) => { if ($("viewer").querySelector(".stage") && !e.ctrlKey && !e.metaKey && !e.altKey) zoomable.key(e.key); });
if (history.state?.viewer) history.replaceState(null, ""); // reloaded with a file open
window.addEventListener("popstate", () => { if ($("viewer").open && !history.state?.viewer) $("viewer").close(); });
$("body").addEventListener("input", fitBody);
$("body").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("composer").requestSubmit(); } });
$("new-channel").addEventListener("submit", newChannel);
$("pair-lookup").addEventListener("submit", pairLookup);
$("pair-approve").addEventListener("click", pairApprove);
$("pair-cancel").addEventListener("click", pairCancel);
$("add-hosted-echo").addEventListener("click", addHostedEcho);
$("connect-form").addEventListener("submit", createConnect);
$("connect-again").addEventListener("click", connectAgain);
$("connect-done").addEventListener("click", () => { if ($("connect-howto").hidden) connectDone(); else closeSheet("add-sheet"); });
$("connect-other").addEventListener("click", forgetConnect);
$("add-sheet").addEventListener("close", () => { if (S.connect?.online) forgetConnect(); });
$("channel-gear").addEventListener("click", () => { renderChannelHead(); openSheet("channel-sheet"); });
$("new-open").addEventListener("click", openNewChannel);
$("add-open").addEventListener("click", openAdd);
$("add-back").addEventListener("click", () => showAdd("pick"));
for (const v of ["code", "mcp", "pair"]) $(`pick-${v}`).addEventListener("click", () => showAdd(v));
for (const w of ["prompt", "cmd"]) $(`way-${w}-tab`).addEventListener("click", () => showWay(w));
// Every sheet closes with its ✕, by pressing beside it, and with Esc or 返回.
for (const d of document.querySelectorAll("dialog.sheet")) {
  d.querySelector(".sheet-close")?.addEventListener("click", () => closeSheet(d.id));
  d.addEventListener("click", (e) => { if (e.target === d) closeSheet(d.id); });
}
$("bot-sheet").addEventListener("close", () => { S.botId = null; });
$("ask").addEventListener("close", () => ask.answer?.(false));
$("ask-yes").addEventListener("click", () => ask.answer?.(true));
$("ask-no").addEventListener("click", () => ask.answer?.(false));
$("to-latest").addEventListener("click", toBottom);
// Stay at the newest message when the keyboard opens or the box grows; offer
// the way back when reading further up.
let stick = true;
$("messages").addEventListener("scroll", () => { stick = nearBottom(); $("to-latest").hidden = $("messages").scrollHeight - $("messages").scrollTop - $("messages").clientHeight < 400; });
$("mention-chips").addEventListener("scroll", chipsEdge);
if (globalThis.ResizeObserver) {
  new ResizeObserver(() => { if (stick) toBottom(); }).observe($("messages"));
  new ResizeObserver(chipsEdge).observe($("mention-chips"));
}
for (const [btn, box, what] of [["connect-copy", "connect-cmd", "指令"], ["connect-copy-prompt", "connect-prompt", "給 agent 的話"], ["mcp-copy", "mcp-url", "網址"]]) {
  $(btn).addEventListener("click", () => copyText($(box).textContent, what, $(btn)));
  $(box).addEventListener("click", () => copyText($(box).textContent, what, $(btn)));
}
$("connect-run").addEventListener("change", () => {
  if (!S.connect?.code) return;
  showCopyable("connect-cmd", connectCommand(S.connect.code));
  showCopyable("connect-prompt", agentPrompt(S.connect.code));
});
$("connect-name").addEventListener("input", () => { if (!$("connect-handle").dataset.touched) $("connect-handle").value = slug($("connect-name").value); renderConnectPreview(); });
$("connect-handle").addEventListener("input", () => { $("connect-handle").dataset.touched = "1"; renderConnectPreview(); });
$("mcp-url").textContent = MCP_URL;
loadLatestVersion();
function setMenu(open) {
  document.body.classList.toggle("menu-open", open);
  $("menu").setAttribute("aria-expanded", String(open));
}
function closeMenu() { setMenu(false); }
$("menu").addEventListener("click", () => setMenu(true));
for (const id of ["menu-close", "scrim"]) $(id).addEventListener("click", closeMenu);
const narrow = window.matchMedia ? window.matchMedia("(max-width: 760px)") : { matches: false };
const syncMenu = () => { $("menu").hidden = !narrow.matches || !S.session || !S.workspace; };
narrow.addEventListener?.("change", syncMenu);
setInterval(tick, 5000);
// Phones pause background tabs and may drop the live connection while you are
// in another app (say, pasting the connect sentence to an agent). Catch up and
// reconnect as soon as the page is visible again.
let hiddenSince = 0;
function catchUp(reconnect) {
  if (!S.session || !S.workspace || document.hidden) return;
  refreshSoon(true);
  if (reconnect && S.channelId) subscribe();
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { hiddenSince = Date.now(); return; }
  catchUp(Date.now() - hiddenSince > 5000);
});
window.addEventListener("focus", () => catchUp(false));
window.addEventListener("online", () => catchUp(true));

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
