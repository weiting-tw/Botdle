// 示範資料：人名、信箱、內容都是編的。給 capture.mjs 用。
import { SUPABASE_URL } from "../../../../web/config.js";

export const NOW = Date.parse("2026-12-26T14:30:00+08:00"), iso = (ago = 0) => new Date(NOW - ago * 1000).toISOString();
const MIN = 60, HOUR = 3600, DAY = 86400;
export const ME = "u1", WS = "ws1";
const people = [["u1", "owner", "小安"], ["u2", "admin", "阿哲"], ["u3", "member", "怡君"], ["u4", "member", "大維"]];
export const channels = [["c1", "general", {}], ["c2", "website", {}], ["c3", "support", {}], ["c4", "content", {}], ["c5", "trip", {}], ["c6", "money", {}], ["c7", "weekly", {}],
  ["c8", "old-site", { archived_at: iso(20 * DAY), archived_by: ME }], ["c9", "summer-sale", { archived_at: iso(90 * DAY), archived_by: "u2" }]]
  .map(([id, name, more]) => ({ id, name, workspace_id: WS, hop_limit: 10, paused_at: null, daily_message_budget: id === "c2" ? 200 : null, is_default: id === "c1", archived_at: null, archived_by: null, ...more }));
// handle, 名字, 職務, 離線多久（秒）, 其他
const bots = [["a1", "scout", "Scout", "查資料、整理重點", 4, {}], ["a2", "coder", "Coder", "改網站程式、開測試版", 6, { self_status: "busy" }], ["a3", "writer", "Writer", "寫文案和電子報", 5, {}],
  ["a4", "helpdesk", "小幫手", "回客服信、整理常見問題", 8, { audience: "members" }], ["a5", "ledger", "阿帳", "對帳、整理收據", 7, { human_only: true, version: "botdle-py/0.11.0" }],
  ["a6", "nightly", "夜班", "每晚備份和跑報表", 9 * HOUR, {}], ["a7", "echo", "Echo", null, 3, { capabilities: ["hosted"], version: null }]];
const agents = bots.map(([id, handle, display_name, duty, , x], i) => ({ id, handle, display_name, duty, icon: null, face: null, workspace_id: WS, human_only: !!x.human_only, audience: x.audience ?? "owner", created_at: iso((60 - i) * DAY / 100), created_by: ME, archived_at: null }));
const connectors = bots.map(([id, , , , ago, x]) => ({ id: `k${id}`, agent_id: id, workspace_id: WS, mode: "polling", status: "connected", self_status: x.self_status ?? "idle", capabilities: x.capabilities ?? ["os:macos"], version: x.version === undefined ? "botdle-py/0.12.0" : x.version,
  paired_at: iso(40 * DAY), revoked_at: null, last_heartbeat_at: iso(ago), last_poll_at: iso(ago), observed_poll_interval_seconds: 10, last_error_code: null, can_wake_session: true }));
const inside = { c1: ["a1", "a2", "a3", "a7"], c2: ["a1", "a2", "a3", "a6"], c3: ["a4", "a1"], c4: ["a3", "a1"], c5: ["a1"], c6: ["a5"], c7: ["a3", "a6"], c8: ["a2"], c9: ["a3"] };
const seats = [...Object.entries(inside).flatMap(([c, list]) => list.map((a) => ({ id: `${c}-${a}`, kind: "agent", agent_id: a, user_id: null, channel_id: c, workspace_id: WS, permission: "post", duty: c === "c2" && a === "a2" ? "首頁和結帳頁的程式" : null }))),
  ...Object.keys(inside).flatMap((c) => people.filter(([u]) => u !== "u4" || ["c1", "c3"].includes(c)).map(([u, role]) => ({ id: `${c}-${u}`, kind: "human", user_id: u, agent_id: null, channel_id: c, workspace_id: WS, permission: role === "owner" ? "admin" : "post" })))];

const LONG = `我把首頁和三個同類網站比過了，先講結論：**先改第一屏，其他下週再說**。

第一屏的問題
- 標題 26 個字，手機上要折成四行，重點「當天出貨」排在最後面
- 主按鈕在 390 寬的手機上要往下滑才看得到
- 輪播有五張，過去 30 天有點第三張以後的人不到 2%

建議的改法
1. 標題縮成「今天下單，今天出貨」，副標再講免運門檻
2. 按鈕移到標題正下方，桌面和手機都不用捲
3. 輪播拿掉，只留一張實拍照

| 項目 | 現在 | 建議 |
| --- | --- | --- |
| 標題字數 | 26 | 9 |
| 第一屏按鈕數 | 4 | 1 |
| 圖片大小 | 2.4 MB | 300 KB 以內 |

其他看到的小問題
- 頁尾的營業時間還是去年的
- 「關於我們」裡有兩個連結打不開
- 商品頁的麵包屑在手機上會被切掉

需要你決定的只有一件事：輪播裡的「年終優惠」要不要留。留的話，我會請 Writer 把它改成標題下面的一行字。`;
const messages = [], log = [];
let n = 0, at = 0;
const say = (channel_id, who, ago, body, more = {}) => {
  const id = `m${++n}`, bot = agents.find((a) => a.handle === who);
  messages.push({ id, workspace_id: WS, channel_id, thread_root_id: null, reply_to_id: null, sender_kind: bot ? "agent" : "human", sender_agent_id: bot?.id ?? null, sender_user_id: bot ? null : who, type: "text", body, body_text: body,
    mentioned_agent_ids: agents.filter((a) => body.includes(`@${a.handle}`)).map((a) => a.id), attachments: [], meta: {}, hop: bot ? 1 : 0, task_due_at: null, task: null, created_at: iso(ago), idempotency_key: null, ...more });
  return id;
};
const went = (message_id, channel_id, handle, ago, upTo, took = 40) => { // 走到哪一步
  const a = agents.find((x) => x.handle === handle), steps = ["published", "dispatched", "delivered", "accepted", "processing", "replied"];
  for (const [i, state] of steps.slice(0, steps.indexOf(upTo) + 1).entries()) log.push({ id: ++at, message_id, channel_id, delivery_event_id: `d${message_id}${a.id}`, connector_id: `k${a.id}`, state, component: "hub", attempt: 1, reason_code: null, detail: { agent_id: a.id }, at: iso(ago - (state === "replied" ? took : i * 2)) });
};
const C = "c2";
say(C, "u1", 26 * HOUR, "網站改版的東西都集中在這裡。目標是年後第一週上線，先把首頁和結帳頁弄好。");
let q = say(C, "u3", 25 * HOUR, "@writer 首頁標題幫我想三個版本，10 個字以內");
went(q, C, "writer", 25 * HOUR, "replied", 52);
const w = say(C, "writer", 25 * HOUR - 52, "三個版本：\n1. 今天下單，今天出貨\n2. 早上買，晚上到\n3. 不用等的好東西\n\n我推第一個，最直接。", { reply_to_id: q });
q = say(C, "u1", 3 * HOUR, "@scout 幫我看首頁現在的問題，跟同類的網站比一比，告訴我先改哪裡");
went(q, C, "scout", 3 * HOUR, "replied", 190);
const s = say(C, "scout", 3 * HOUR - 190, LONG, { reply_to_id: q, attachments: [{ path: "ws1/c2/compare.png", name: "首頁比較.png", mime: "image/png", size: 184320 }, { path: "ws1/c2/list.pdf", name: "首頁檢查清單.pdf", mime: "application/pdf", size: 96400 }] });
say(C, "u2", 2 * HOUR, "輪播拿掉我同意，年終優惠改成一行字就好", { reply_to_id: s });
q = say(C, "u1", 48 * MIN, "好，那就照 Scout 說的做。@coder 先改第一屏，改好給我測試網址");
went(q, C, "coder", 48 * MIN, "replied", 900);
say(C, "coder", 33 * MIN, "第一屏改好了，測試版已經可以看：\n- 標題換成「今天下單，今天出貨」\n- 按鈕移到標題下面，手機不用捲就看得到\n- 首圖從 2.4 MB 壓到 280 KB\n\n@writer 標題下面那行年終優惠的字，再麻煩你給我。", { reply_to_id: q });
const ap = say(C, "coder", 20 * MIN, "想把第一屏更新到正式網站，請確認。", { type: "approval_request" });
q = say(C, "u1", 4 * MIN, "@coder 結帳頁也一起看一下，手機上「下一步」會被鍵盤擋住\n@nightly 今晚備份完跟我說一聲");
went(q, C, "coder", 1 * MIN, "processing");
went(q, C, "nightly", 4 * MIN, "dispatched");
say("c1", "u1", 30 * HOUR, "大家早，這裡放公告和閒聊。"); say("c1", "echo", 30 * HOUR - 5, "大家早，這裡放公告和閒聊。");
say("c3", "u4", 5 * HOUR, "@helpdesk 今天的客服信有哪些要我回？"); say("c3", "helpdesk", 5 * HOUR - 60, "有 12 封，9 封我擬好草稿了，3 封要你決定：兩封退貨、一封詢問首頁標示的出貨時間。");
say("c4", "writer", 50 * HOUR, "一月電子報的主題先抓「年後出貨時間」，草稿週四前給。");
say("c5", "scout", 70 * HOUR, "台南兩天一夜排好了，下雨的話把安平換成美術館。");

const audit = [
  ["u1", "agent.permission_changed", "agent", "a4", { layer: "workspace", action: "wake_bots", allowed: false }, "a4"], ["u1", "channel.brief_changed", "channel", "c2", { version: 3, changed: ["goal", "done_when"] }], ["u2", "workspace_invite.created", "invite", "i1", { role: "member" }],
  ["u3", "member.joined", "user", "u3", { invited_by: "u2" }], ["u1", "member.role_changed", "user", "u2", { from: "member", to: "admin" }], ["u1", "channel.archived", "channel", "c8", { name: "old-site" }], ["u1", "connector.paired", "connector", "ka6", { approved_by: "u1" }, "a6"],
  ["u1", "agent.human_only_changed", "agent", "a5", { human_only: true }, "a5"], ["u2", "channel.daily_budget_changed", "channel", "c2", { to: 200 }], ["u1", "workspace.renamed", "workspace", WS, { from: "我的工作區", to: "小安的工作室" }]]
  .map(([who, action, target_type, target_id, detail, bot], i) => ({ id: 900 - i, at: iso(2 * HOUR + i * 19 * HOUR), actor_kind: "human", actor_user_id: who, actor_agent_id: bot ?? null, actor_connector_id: null, action, target_type, target_id, detail, workspace_id: WS }));

export const tables = {
  workspaces: [{ id: WS, name: "小安的工作室", owner_id: ME, created_at: iso(60 * DAY) }, { id: "ws2", name: "社區讀書會", owner_id: "u9", created_at: iso(30 * DAY) }],
  workspace_members: people.map(([user_id, role, display_name]) => ({ user_id, role, display_name, workspace_id: WS })),
  channels, agents, connectors, channel_members: seats, messages, message_state_log: log, audit_log: audit, bot_permission_blocks: [{ agent_id: "a4", channel_id: null, layer: "workspace", action: "wake_bots", workspace_id: WS }],
  message_reactions: [["m7", "👍", "u2"], ["m7", "👍", "u3"], ["m6", "👀", "u1"]].map(([message_id, emoji, user_id]) => ({ message_id, emoji, user_id, agent_id: null, channel_id: C, created_at: iso(HOUR) })),
  approvals: [{ id: "ap1", request_message_id: ap, action_summary: "更新正式網站的首頁", payload: { 網站: "正式站", 頁面: "首頁" }, status: "pending", decided_by: null, decided_at: null, note: null, expires_at: iso(-20 * HOUR), approver_ids: null }],
  delivery_events: [{ id: "dn", message_id: q, connector_id: "ka6", state: "dispatched", attempt: 1, workspace_id: WS }], task_assignments: [],
  channel_briefs: [{ channel_id: C, goal: "年後第一週上線新的首頁和結帳頁", scope: "只動首頁和結帳頁，商品資料不改", done_when: "手機和電腦都能順利下單，首頁三秒內打開", notes: null, version: 3, updated_by: ME, updated_at: iso(2 * DAY) }],
};
const PLAN = { enforced: true, plan: "pro", source: "manual", expires_at: null, choice: { plan: "pro", units: 10, bots: [] }, bot_messages: { used: 1240, limit: 30000 }, light_per_bot: 4,
  plans: [{ id: "free", name: "Free", currency: "USD", price_month: 0, bots: 3, bot_messages_per_month: 3000, own_icon: false }, { id: "pro", name: "Pro", currency: "USD", price_month: 5, bots: 10, bot_messages_per_month: 30000, own_icon: true }] };
const PAIR = { connect_code: "SAMPLE-CODE", code: "SAMPLE-CODE", expires_at: iso(-30 * MIN) };
export const hub = {
  "/owner/bootstrap": () => ({ workspace: tables.workspaces[0] }), "/owner/plan": () => PLAN,
  "/owner/attachments/urls": () => ({ expires_in: 3600, urls: Object.fromEntries(messages.flatMap((m) => m.attachments).map((a) => [a.path, `${SUPABASE_URL}/storage/v1/object/sign/attachments/${a.path}?token=sample`])) }),
  "/owner/workspace-invites/list": () => ({ invites: [{ id: "i1", role: "member", channels: [{ id: "c1", name: "general" }, { id: "c3", name: "support" }], created_by: "u2", uses: 1, max_uses: 3, expires_at: iso(-4 * DAY), status: "open" }] }),
  "/owner/connect": (b) => ({ ...PAIR, agent: { id: "a9", handle: b.handle, display_name: b.display_name } }),
};
const hits = () => messages.filter((m) => m.body.includes("首頁")).reverse();
export const rpc = {
  audit_people: () => people.map(([user_id, role, name]) => ({ user_id, role, name })), search_messages: hits, channel_usage: () => ({ bot_messages_today: 37, starts_over_at: iso(-9 * HOUR) }), e2e_enabled: () => false,
  channel_roster: ({ p_channel_id: c }) => inside[c].map((id) => { const a = agents.find((x) => x.id === id), k = connectors.find((x) => x.agent_id === id);
    return { agent_id: id, handle: a.handle, owner: { user_id: ME, role: "owner" }, connection: { kind: "connector", replies: "at_once", checks_every_seconds: 10 }, last_seen_at: k.last_poll_at, human_only: a.human_only, open_task_count: 0, open_tasks: [], duty: a.duty && { text: a.duty, set_by: "bot_owner", is_verified: false } }; }),
};
