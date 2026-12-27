// A channel: making it, its settings, its bots and people, invite links, pausing, archiving, deleting.
import { x, scene, snap, phone, desk, done } from "./base.mjs";
const { U } = x, T = x.zhHant.text, WS = "ws1", CH = "c-general", iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();

// What browser.mjs' server does not do: new rows, changes and deletions in the tables of a channel. p.no: [method and table, status, answer] of what is refused.
const answers = (p, req) => {
  const url = new URL(req.url()), table = /^\/rest\/v1\/(channels|channel_members)$/.exec(url.pathname)?.[1], method = req.method();
  if (p.no && p.no[0] === `${method} ${/^\/rest\/v1\/(?:rpc\/)?(\w+)$/.exec(url.pathname)?.[1]}`) return p.no.slice(1);
  if (!table || !["POST", "PATCH", "DELETE"].includes(method)) return x.answer(p, req);
  const mine = (r) => [...url.searchParams].every(([k, v]) => !v.startsWith("eq.") || v === `eq.${r[k]}`);
  if (method === "DELETE") { p.tables[table] = p.tables[table].filter((r) => !mine(r)); return [204, ""]; }
  if (method === "PATCH") { const rows = p.tables[table].filter(mine); for (const r of rows) Object.assign(r, req.postDataJSON()); return [200, rows]; }
  const rows = [req.postDataJSON()].flat().map((r, i) => ({ archived_at: null, is_default: false, paused_at: null, hop_limit: 10, daily_message_budget: null, id: `new-${p.calls.length}-${i}`, ...r }));
  p.tables[table].push(...rows); return [201, rows];
};
const open = (more = {}) => phone({ answers, ...more });
/** A workspace with people and bots, whose default channel is trip, so that general has every setting. */
function room(p, { member = false, brief = true } = {}) {
  x.busy(p);
  p.tables.channels = p.tables.channels.map((c) => ({ archived_at: null, is_default: c.name === "trip", ...c }));
  p.tables.channel_briefs = brief ? [{ channel_id: CH, workspace_id: WS, goal: "排好週末三天兩夜的行程", scope: "只排台中市區，不訂房", done_when: "每一天都有時間、地點和交通", notes: "小孩同行，中午要休息", version: 3, updated_by: U, updated_at: iso(7200) }] : [];
  p.tables.bot_permission_blocks = [];
  p.tables.agents[0].duty = "查資料、整理成表格";
  p.rpc.channel_usage = { bot_messages_today: 42, starts_over_at: new Date(Date.UTC(2026, 0, 2)).toISOString() };
  p.rpc.push_state = x.PUSH ?? { offered: true, site: x.origin, public_key: Buffer.alloc(65, 4).toString("base64url"), hide_names: false, muted: [], devices: 0 };
  const seat = (agent_id, connection, more = {}) => ({ agent_id, connection, owner: { user_id: U }, last_seen_at: iso(3), human_only: false, open_task_count: 0, open_tasks: [], ...more });
  p.rpc.channel_roster = [seat("a1", { replies: "at_once" }, { open_task_count: 2, open_tasks: [{ title: "找親子餐廳", state: "doing" }, { title: "查開放時間", state: "timeout" }] }),
    seat("a2", { replies: "when_it_checks", checks_every_seconds: 300 }, { duty: { text: "寫程式" } }), seat("a3", { replies: "when_it_runs" }, { last_seen_at: iso(9000), human_only: true }), seat("a4", { replies: "not_connected" }, { last_seen_at: null })];
  if (member) { p.tables.workspace_members[0].role = "member"; p.tables.workspace_members[1].role = "owner"; p.hub["/owner/bootstrap"] = () => ({ workspace: { id: WS, name: "我的工作區", owner_id: "u2" } }); }
}
const enter = async (b) => { // the page opens at the default channel, a person goes on to general
  await b.page.goto(x.home); await b.$("#channel-gear").waitFor(); await b.page.waitForLoadState("networkidle");
  if (!(await b.$("#channel-title").innerText()).includes("general")) { if (await b.$("#menu").isVisible()) await b.$("#menu").click(); await b.$("#channels li", { hasText: "general" }).locator("button").first().click(); }
  await b.$("#messages .msg").first().waitFor(); await b.page.waitForLoadState("networkidle");
};
const into = async (b, more) => { room(b.p, more); more?.change?.(b.p.tables, b.p); await enter(b); };
const settings = async (b, more) => { await into(b, more); await b.$("#channel-gear").click(); await b.$("#channel-brief h3").waitFor(); await b.$("#channel-bots details").first().waitFor(); };
const toast = (b, text) => b.$("#toast", { hasText: text }).waitFor();
const quiet = (b) => b.$("#toast").waitFor({ state: "hidden" });
const GEAR = "點右上的調整圖示（頻道設定）";

// ---- a new channel ----
const NEW = "點左上選單 › 頻道旁邊的 ＋", make = async (b, name) => { await b.$("#new-channel-name").fill(name); await b.$("#new-channel-submit").click(); };
await scene("new channel", open(), async (b) => {
  await into(b); await x.openNew(b); await snap(b, "room-01-new", { title: "新增頻道", how: NEW });
  await make(b, ""); await b.$("#new-channel-msg", { hasText: T["new.noname"] }).waitFor(); await snap(b, "room-02-new-no-name", { title: "新增頻道：沒有填名字", how: `${NEW} › 直接點「建立頻道」` });
  await make(b, "週末旅行"); await b.$("#new-channel-msg", { hasText: "只能用" }).waitFor(); await snap(b, "room-03-new-bad-name", { title: "新增頻道：名字用了中文", how: `${NEW} › 名字打中文 › 點「建立頻道」` });
  b.p.no = ["POST channels", 409, { code: "23505", message: "duplicate key value violates unique constraint" }]; await make(b, "general"); await b.$("#new-channel-msg", { hasText: "沒有建成" }).waitFor();
  await snap(b, "room-04-new-taken", { title: "新增頻道：名字已經有人用", how: `${NEW} › 打已經有的名字 › 點「建立頻道」` });
  b.p.no = null; await make(b, "weekend"); await toast(b, "建好了"); await snap(b, "room-08-new-done", { title: "頻道建好了", how: `${NEW} › 取名字 › 點「建立頻道」` });
});
await scene("new channel archived", open(), async (b) => {
  await into(b, { change: (t) => t.channels.push({ ...t.channels[1], id: "c-old", name: "spring", is_default: false, archived_at: iso(90000), archived_by: U }) }); await x.openNew(b);
  b.p.no = ["POST channels", 409, { code: "23505", message: "duplicate key value violates unique constraint" }]; await make(b, "spring"); await b.$("#new-channel-msg", { hasText: "有一個封存的頻道" }).waitFor();
  await snap(b, "room-05-new-archived", { title: "新增頻道：封存的頻道已用這個名字", how: `${NEW} › 打一個封存頻道的名字 › 點「建立頻道」` });
});
await scene("new channel busy", open(), async (b) => {
  await into(b); await x.openNew(b); await b.page.route(/rest\/v1\/channels\?/, (r) => r.request().method() === "POST" ? undefined : r.fallback()); await make(b, "weekend"); await b.$("#new-channel-submit", { hasText: "建立中" }).waitFor();
  await snap(b, "room-06-new-busy", { title: "正在建立頻道", how: `${NEW} › 點「建立頻道」的當下` });
});
await scene("new channel without bots", open(), async (b) => {
  await into(b); await x.openNew(b); b.p.no = ["POST channel_members", 500, { message: "failed to fetch" }]; await b.$("#new-channel-bots input").first().check(); await make(b, "weekend"); await toast(b, "沒加進去");
  await snap(b, "room-07-new-no-bots", { title: "頻道建好了，但 bot 沒加進去", how: `${NEW} › 選 bot › 點「建立頻道」時網路斷了` });
});
await scene("new channel locked", open(), async (b) => {
  x.lockable(b.p); await into(b, { change: (t) => { for (const c of t.channels) c.e2e = false; } }); await x.drawn(b); await x.openNew(b); await b.$("#new-channel-kind").waitFor();
  await snap(b, "room-09-new-kinds", { title: "新增頻道，可以選 🔒，還沒有鑰匙", how: NEW });
  await b.$("#new-kind-keys").click(); await x.makeKeys(b); await b.$("#e2e-sheet").waitFor({ state: "hidden" }); await b.$("#new-kind-keys").waitFor({ state: "hidden" }); await b.$("#new-kind-locked").check(); await quiet(b);
  await snap(b, "room-10-new-locked", { title: "新增 🔒 頻道，已經有鑰匙", how: `${NEW} › 選「🔒 頻道（試用）」` });
});

// ---- the menu of a channel ----
const MENU = "點左上選單 › 頻道右邊的 ⋯", menu = async (b, name) => { await b.$("#menu").click(); await b.$("#channels li", { hasText: name }).locator(".channel-more").click(); await b.$("#channel-menu button").first().waitFor(); };
await scene("channel menu", open(), async (b) => {
  await into(b); await menu(b, "general"); await snap(b, "room-11-menu", { title: "一個頻道的選單", how: MENU, of: "#channel-menu" });
  await b.page.keyboard.press("Escape"); await b.$("#channel-menu").waitFor({ state: "hidden" }); await b.$("#channels li", { hasText: "trip" }).locator(".channel-more").click(); await b.$("#channel-menu [aria-disabled]").waitFor();
  await snap(b, "room-12-menu-default", { title: "預設頻道的選單", how: `${MENU}（預設頻道）`, of: "#channel-menu" });
});

// ---- the settings, for who runs the workspace ----
await scene("settings owner", open(), async (b) => {
  await settings(b); await b.$("#channel-used", { hasText: "42" }).waitFor(); await b.$("#channel-options button").first().waitFor(); await snap(b, "room-13-settings", { title: "頻道設定（擁有者）", how: GEAR });
  await b.$("#channel-bots details > summary", { hasText: "Scout" }).click(); await b.$("details[open] .member-more").first().waitFor(); await snap(b, "room-14-settings-bot", { title: "頻道設定：點開一個 bot", how: `${GEAR} › 點 bot 的名字` });
  await b.$("#channel-bots details > summary", { hasText: "Scout" }).click(); await b.$("#channel-bots details > summary", { hasText: "加入 bot" }).click(); await b.$(".add-bot").first().waitFor(); await snap(b, "room-15-settings-add", { title: "頻道設定：加入 bot", how: `${GEAR} › 加入 bot` });
  await b.$(".add-bot").first().click(); await toast(b, "已把"); await snap(b, "room-16-bot-added", { title: "bot 加進頻道了", how: `${GEAR} › 加入 bot › 點「加入」`, tall: false });
});
await scene("settings about rights", open(), async (b) => {
  await settings(b); await b.$("#channel-guard summary").click(); await b.$("#channel-guard .fold-body").waitFor(); await snap(b, "room-17-settings-rights", { title: "頻道設定：這些權限管到哪裡", how: `${GEAR} › 點「這些權限管到哪裡」` });
  await b.$("#channel-guard summary").click(); await b.$("#channel-brief details summary").click(); await b.$("#channel-brief dl").waitFor(); await snap(b, "room-18-settings-brief", { title: "頻道設定：看給 bot 的說明", how: `${GEAR} › 點「目標」那一列` });
});
await scene("settings rights taken", open(), async (b) => {
  await settings(b, { change: (t) => { t.bot_permission_blocks = [["a1", "workspace", CH, "wake_bots"], ["a2", "bot_owner", null, "attach_files"], ["a2", "workspace", null, "create_tasks"], ["a2", "bot_owner", null, "wake_bots"], ["a2", "workspace", null, "wake_bots"]].map(([agent_id, layer, channel_id, action]) => ({ agent_id, layer, channel_id, action })); } });
  for (const name of ["Scout", "Coder"]) await b.$("#channel-bots details > summary", { hasText: name }).click(); await b.$(".row-guard .help").nth(2).waitFor(); await snap(b, "room-19-rights-off", { title: "頻道設定：有些事不能做", how: `${GEAR} › 點有「不能」標記的 bot` });
  await b.$("details[open] .row-guard input:checked:not(:disabled)").first().click(); await toast(b, "不能再"); await snap(b, "room-20-right-switched", { title: "關掉 bot 的一個權限", how: `${GEAR} › 點 bot › 關掉一個開關`, tall: false });
  await quiet(b); await b.$("details[open] .row-guard input:not(:checked):not(:disabled)").first().click(); await toast(b, "現在可以"); await snap(b, "room-38-right-on", { title: "打開 bot 的一個權限", how: `${GEAR} › 點 bot › 打開一個開關`, tall: false });
});
await scene("settings rights unread", open(), async (b) => {
  await into(b); b.p.no = ["GET bot_permission_blocks", 500, { message: "failed to fetch" }]; await b.$("#channel-gear").click(); await b.$("#channel-guard", { hasText: "讀不到" }).waitFor(); await snap(b, "room-21-rights-unread", { title: "頻道設定：讀不到 bot 能做的事", how: `網路不穩時，${GEAR}` });
});
await scene("settings about unread", open(), async (b) => {
  await into(b); b.p.no = ["POST channel_roster", 500, { message: "failed to fetch" }]; await b.$("#channel-gear").click(); await toast(b, "讀不到頻道說明"); await b.$("#channel-bots details > summary", { hasText: "Scout" }).click();
  await snap(b, "room-22-about-unread", { title: "頻道設定：讀不到頻道說明和名冊", how: `網路不穩時，${GEAR} › 點一個 bot` });
});
await scene("settings empty", open(), async (b) => {
  await into(b, { brief: false, change: (t, p) => { t.channel_members = []; p.rpc.channel_roster = []; p.rpc.channel_usage = { bot_messages_today: 0, starts_over_at: new Date(Date.UTC(2026, 0, 2)).toISOString() }; } });
  await b.$("#channel-gear").click(); await b.$("#brief-edit").waitFor(); await snap(b, "room-23-settings-empty", { title: "新頻道的設定：沒有 bot、沒有說明", how: `打開剛建好的頻道 › ${GEAR}` });
});
await scene("brief writing", open(), async (b) => {
  await settings(b); await b.$("#brief-edit").click(); await b.$("#channel-brief textarea").first().waitFor(); await snap(b, "room-24-brief-edit", { title: "寫給 bot 的說明", how: `${GEAR} › 編輯說明` });
  b.p.hub[`/owner/channels/${CH}/brief`] = () => [409, { message: "the brief is at version 4" }]; await b.$("#channel-brief .primary").click(); await b.$("#channel-brief [role=status]", { hasText: "有人在你編輯" }).waitFor();
  await snap(b, "room-25-brief-changed", { title: "說明剛剛被別人改過", how: `${GEAR} › 編輯說明 › 點「儲存」時別人先存了` });
  b.p.hub[`/owner/channels/${CH}/brief`] = () => ({}); await b.$("#channel-brief .primary").click(); await toast(b, "說明存好了"); await snap(b, "room-26-brief-saved", { title: "說明存好了", how: `${GEAR} › 編輯說明 › 點「儲存」`, tall: false });
});
await scene("limits", open(), async (b) => {
  await settings(b); const box = b.$("#channel-budget"), set = async (v) => { await box.fill(v); await box.press("Tab"); };
  await set("0"); await toast(b, "要填 1 到"); await snap(b, "room-27-limit-wrong", { title: "每日則數填錯", how: `${GEAR} › 上限 › 填 0`, tall: false });
  await set("40"); await toast(b, "每天最多發 40"); await b.$("#channel-used .pill").waitFor(); await snap(b, "room-28-limit-full", { title: "設了每日則數，今天已用完", how: `${GEAR} › 上限 › 填 40` });
  await set(""); await toast(b, "不再限制"); await snap(b, "room-29-limit-none", { title: "取消每日則數", how: `${GEAR} › 上限 › 清空`, tall: false });
});
await scene("removing a bot", open(), async (b) => {
  await settings(b); await b.$("#channel-bots details > summary", { hasText: "Coder" }).click(); await b.$("details[open] .remove-bot").click(); await b.$("#ask").waitFor(); await snap(b, "room-30-remove-bot", { title: "把 bot 移出頻道", how: `${GEAR} › 點 bot › 移出` });
  b.p.no = ["DELETE channel_members", 500, { message: "failed to fetch" }]; await b.$("#ask-yes").click(); await toast(b, "移除失敗"); await snap(b, "room-31-remove-failed", { title: "移出 bot 失敗", how: "移出 bot 時網路斷了", tall: false });
  await quiet(b); b.p.no = ["POST channel_members", 500, { message: "failed to fetch" }]; await b.$("#channel-bots details > summary", { hasText: "加入 bot" }).click(); await b.$(".add-bot").first().click(); await toast(b, "加入失敗"); await snap(b, "room-32-add-failed", { title: "加入 bot 失敗", how: "加入 bot 時網路斷了", tall: false });
});
const PLAIN = "一般成員";
await scene("settings member", open(), async (b) => {
  await settings(b, { member: true }); await b.$("#channel-limits", { hasText: "只有 workspace" }).waitFor(); await b.$("#channel-bots details > summary", { hasText: "Coder" }).click(); await b.$("details[open] .member-more").first().waitFor();
  await snap(b, "room-33-settings-member", { title: `頻道設定（${PLAIN}）`, how: `${PLAIN} › ${GEAR} › 點一個 bot` });
});
await scene("settings member paused", open(), async (b) => {
  await settings(b, { member: true, change: (t) => { t.channels[0].paused_at = iso(1200); } }); await b.$("#channel-paused").waitFor(); await snap(b, "room-34-settings-member-paused", { title: `暫停中的頻道設定（${PLAIN}）`, how: `${PLAIN} › 打開暫停的頻道 › ${GEAR}` });
  await b.$("#channel-sheet .sheet-close").click(); await b.$("#paused-note").waitFor(); await snap(b, "room-35-paused-member", { title: `頻道已暫停（${PLAIN}）`, how: `${PLAIN} › 打開暫停的頻道` });
});
await scene("settings other bots", open(), async (b) => {
  await settings(b, { change: (t) => { t.agents[2].human_only = true; t.agents[3].plan_pause = "bots"; } }); for (const name of ["Writer", "Ada"]) await b.$("#channel-bots details > summary", { hasText: name }).click(); await b.$("details[open] .member-more").nth(1).waitFor();
  await snap(b, "room-37-other-bots", { title: "頻道設定：只聽真人、還沒連線過的 bot", how: `${GEAR} › 點這些 bot 的名字` });
});
await scene("settings default", open(), async (b) => {
  await into(b, { change: (t) => { for (const c of t.channels) c.is_default = c.id === CH; } }); await b.$("#channel-gear").click(); await b.$("#channel-stays").waitFor(); await snap(b, "room-36-settings-default", { title: "預設頻道的設定", how: `打開預設頻道 › ${GEAR}`, of: "#channel-options" });
});

// ---- pausing, archiving, deleting ----
await scene("pausing", open(), async (b) => {
  await settings(b); await b.$("#channel-pause").click(); await b.$("#ask").waitFor(); await snap(b, "room-40-pause", { title: "暫停頻道", how: `${GEAR} › 暫停` });
  await b.$("#ask-yes").click(); await toast(b, "已暫停"); await snap(b, "room-39-pause-done", { title: "頻道暫停好了", how: `${GEAR} › 暫停 › 暫停`, tall: false }); await quiet(b); await b.$("#channel-bots details > summary", { hasText: "加入 bot" }).click(); await b.$("#others-paused").waitFor(); await snap(b, "room-41-settings-paused", { title: "暫停中的頻道設定", how: `暫停頻道 › ${GEAR} › 加入 bot` });
  await b.$("#channel-sheet .sheet-close").click(); await b.$("#paused-note").waitFor(); await snap(b, "room-42-paused", { title: "頻道已暫停（擁有者）", how: "打開暫停的頻道" });
  await b.$("#paused-resume").click(); await toast(b, "已恢復"); await snap(b, "room-43-resumed", { title: "頻道恢復了", how: "打開暫停的頻道 › 恢復" });
});
await scene("pausing failed", open(), async (b) => { await settings(b); await b.$("#channel-pause").click(); await b.$("#ask").waitFor(); b.p.no = ["PATCH channels", 500, { message: "failed to fetch" }]; await b.$("#ask-yes").click(); await toast(b, "沒存成功"); await snap(b, "room-44-pause-failed", { title: "沒存成功", how: "暫停頻道時網路斷了", tall: false }); });
await scene("archiving", open(), async (b) => {
  await settings(b); await b.$("#channel-archive").click(); await b.$("#ask").waitFor(); await snap(b, "room-45-archive", { title: "封存頻道", how: `${GEAR} › 封存` });
  b.p.hub[`/owner/channels/${CH}/archive`] = () => [403, { message: "only an owner or admin, or an admin of the channel, can do this" }]; await b.$("#ask-yes").click(); await toast(b, "沒有封存"); await snap(b, "room-46-archive-failed", { title: "封存失敗", how: "封存時，自己剛好不再是管理員", tall: false });
  await quiet(b); b.p.hub[`/owner/channels/${CH}/archive`] = (q, p) => { Object.assign(p.tables.channels[0], { archived_at: q.archived ? iso() : null, archived_by: q.archived ? U : null }); return {}; };
  await b.$("#channel-archive").click(); await b.$("#ask-yes").click(); await toast(b, "已封存"); await b.$("#channel-title", { hasText: "trip" }).waitFor(); await snap(b, "room-47-archived-done", { title: "頻道封存了，回到預設頻道", how: `${GEAR} › 封存 › 封存` });
});
const old = { change: (t) => { Object.assign(t.channels[0], { archived_at: iso(90000), archived_by: U }); } };
const archived = async (b, more = old) => { room(b.p, more); more.change(b.p.tables, b.p); await b.page.goto(x.home); await b.$("#menu").waitFor(); await b.page.waitForLoadState("networkidle"); await b.$("#menu").click(); await b.$("#set-open").click(); await b.$("#archived-open").click(); await b.$("#archived-list, #archived-none").first().waitFor({ state: "attached" }); };
const LIST = "點左上選單 › 設定 › 封存頻道";
await scene("archived list", open(), async (b) => {
  await archived(b); await b.$("#archived-list summary").click(); await b.$("#archived-list .danger").waitFor(); await snap(b, "room-48-archived-list", { title: "封存的頻道", how: `${LIST} › 點 ⋯` });
  await b.$("#archived-list .archived-name").click(); await b.$("#archived-note").waitFor(); await b.$("#messages .msg").first().waitFor(); await snap(b, "room-50-archived-channel", { title: "看一個封存的頻道", how: `${LIST} › 點頻道名稱` });
  await b.$("#channel-gear").click(); await b.$("#channel-options button").first().waitFor(); await b.$("#channel-brief h3").waitFor(); await snap(b, "room-51-archived-settings", { title: "封存頻道的設定", how: `${LIST} › 點頻道名稱 › ${GEAR}` });
  b.p.hub[`/owner/channels/${CH}/archive`] = () => [409, { message: "failed to fetch" }]; await b.$("#channel-restore").click(); await toast(b, "沒有還原"); await snap(b, "room-52-restore-failed", { title: "還原失敗", how: "還原時網路斷了" });
  await quiet(b); b.p.hub[`/owner/channels/${CH}/archive`] = (q, p) => { Object.assign(p.tables.channels[0], { archived_at: null, archived_by: null }); return {}; }; await b.$("#channel-restore").click(); await toast(b, "已還原"); await b.$("#channel-sheet .sheet-close").click(); await snap(b, "room-53-restored", { title: "頻道還原了", how: `${LIST} › 還原` });
});
await scene("archived none", open(), async (b) => {
  await archived(b); b.p.hub[`/owner/channels/${CH}/archive`] = (q, p) => { Object.assign(p.tables.channels[0], { archived_at: null, archived_by: null }); return {}; }; await b.$("#archived-list .small-btn").first().click(); await b.$("#archived-none").waitFor(); await quiet(b);
  await snap(b, "room-49-archived-none", { title: "沒有封存的頻道了", how: `${LIST} › 把最後一個還原` });
});
await scene("deleting", open(), async (b) => {
  await settings(b); await b.$("#channel-delete").click(); await b.$("#delete-sheet").waitFor(); await snap(b, "room-54-delete", { title: "永久刪除頻道", how: `${GEAR} › 永久刪除` });
  await b.$("#delete-name").fill("genera"); await snap(b, "room-55-delete-wrong-name", { title: "永久刪除：名稱還不對，不能按", how: `${GEAR} › 永久刪除 › 打錯名稱` });
  b.p.hub[`/owner/channels/${CH}/delete`] = () => [409, { message: "name_mismatch: other name" }]; await b.$("#delete-name").fill("general"); await b.$("#delete-yes").click(); await b.$("#delete-msg", { hasText: "沒有刪除" }).waitFor(); await snap(b, "room-57-delete-failed", { title: "沒有刪除", how: `${GEAR} › 永久刪除 › 頻道剛被改名` });
  await b.page.route(/\/delete$/, () => {}); await b.$("#delete-yes").click(); await b.$("#delete-yes", { hasText: "刪除中" }).waitFor(); await snap(b, "room-56-delete-busy", { title: "正在刪除", how: `${GEAR} › 永久刪除 › 打對名稱 › 點「永久刪除」` });
});
await scene("deleted", open(), async (b) => {
  b.p.hub = {}; await settings(b); b.p.hub[`/owner/channels/${CH}/delete`] = (q, p) => { p.tables.channels = p.tables.channels.filter((c) => c.id !== CH); return {}; };
  await b.$("#channel-delete").click(); await b.$("#delete-name").fill("general"); await b.$("#delete-yes").click(); await toast(b, "已永久刪除"); await b.$("#channel-title", { hasText: "trip" }).waitFor(); await snap(b, "room-58-deleted", { title: "頻道已永久刪除", how: `${GEAR} › 永久刪除 › 打對名稱 › 點「永久刪除」` });
});

// ---- people and invite links ----
const PEOPLE = "點左上選單 › 設定 › 成員";
const people = async (b, links = [], more) => {
  room(b.p, more); b.p.tables.workspaces = [{ id: WS, name: "我的工作區", owner_id: U }];
  const link = (id, status, more = {}) => ({ id, role: "member", max_uses: 1, uses: 0, created_by: U, expires_at: iso(-600000), status, channels: [{ id: CH, name: "general" }], ...more });
  b.p.links = links.map(([id, status, more]) => link(id, status, more)); b.p.hub["/owner/workspace-invites/list"] = (q, p) => ({ invites: p.links });
  b.p.hub["/owner/workspace-invites/create"] = (q, p) => { p.links.unshift(link("i9", "open")); return { id: "i9", token: "sample-".repeat(6) }; };
  await enter(b); await b.$("#menu").click(); await b.$("#set-open").click(); await b.$("#people-open").click(); await b.$("#link-form").waitFor();
};
await scene("people", open(), async (b) => {
  await people(b, [["i1", "open"], ["i2", "used_up", { uses: 1 }], ["i3", "expired", { expires_at: iso(600000) }], ["i4", "revoked", { role: "admin", channels: [] }]]);
  await snap(b, "room-60-people", { title: "成員和邀請連結", how: PEOPLE });
  await b.$("#ws-people summary").first().click(); await b.$(".member-acts").waitFor(); await snap(b, "room-61-person", { title: "管理一個成員", how: `${PEOPLE} › 點成員的名字` }); await b.$("#ws-people summary").first().click();
  await b.$("#link-role").selectOption("admin"); await snap(b, "room-62-link-admin", { title: "邀請連結：請人來當管理員", how: `${PEOPLE} › 加入後是 › 管理員` }); await b.$("#link-role").selectOption("member");
  await b.$("#link-form fieldset input:checked").uncheck(); await b.$("#link-form .primary").click(); await b.$("#link-form .error", { hasText: "至少選" }).waitFor(); await snap(b, "room-63-link-no-channel", { title: "邀請連結：沒選頻道", how: `${PEOPLE} › 不選頻道 › 建立邀請連結` });
});
await scene("link made", open(), async (b) => {
  await b.context.grantPermissions(["clipboard-read", "clipboard-write"]); await people(b); b.p.hub["/owner/workspace-invites/create"] = ((make) => { let n = 0; return (q, p) => n++ ? make(q, p) : [400, { message: "too many open invite links" }]; })(b.p.hub["/owner/workspace-invites/create"]);
  await b.$("#link-form .primary").click(); await b.$("#link-form .error", { hasText: "沒有建立" }).waitFor(); await snap(b, "room-64-link-failed", { title: "邀請連結沒有建立成功", how: `${PEOPLE} › 建立邀請連結（已經有太多連結）` });
  await b.$("#link-form .primary").click(); await b.$("#link-url").waitFor(); await snap(b, "room-65-link-made", { title: "邀請連結做好了", how: `${PEOPLE} › 建立邀請連結` });
  await b.$("#link-copy").click(); await toast(b, "已複製"); await snap(b, "room-66-link-copied", { title: "邀請連結複製好了", how: `${PEOPLE} › 建立邀請連結 › 複製邀請連結` });
  await quiet(b); b.p.hub["/owner/workspace-invites/i9/revoke"] = (q, p) => { p.links[0].status = "revoked"; return {}; }; await b.$("#ws-links .member button").click(); await toast(b, "收回了"); await snap(b, "room-67-link-revoked", { title: "收回邀請連結", how: `${PEOPLE} › 收回` });
});
await scene("asking a person", open(), async (b) => {
  await people(b); await b.$("#ws-people summary").first().click(); await b.$(".member-acts .danger").click(); await b.$("#ask").waitFor(); await snap(b, "room-68-remove-person", { title: "把成員移出工作區", how: `${PEOPLE} › 點成員 › 移出工作區` }); await b.$("#ask-no").click();
  await b.$(".member-acts > button:not(.danger)").click(); await b.$("#ask").waitFor(); await snap(b, "room-69-make-admin", { title: "設為管理員", how: `${PEOPLE} › 點成員 › 設為管理員` });
});
await scene("no such channel", open(), async (b) => { await into(b); await b.page.goto(`${x.home}?no=1#c=00000000-0000-4000-8000-000000000009`); await b.$("#toast", { hasText: "沒有這個頻道" }).waitFor(); await snap(b, "room-70-no-channel", { title: "連結的頻道不存在", how: "點開一個已刪除頻道的連結" }); });

// ---- what a bot is for, and its name ----
await scene("duty", open(), async (b) => {
  await settings(b); await b.$("#channel-bots details > summary", { hasText: "Scout" }).click(); await b.$("details[open] .duty-open").click(); await b.$("#bot-body .duties").waitFor(); await snap(b, "room-71-duty", { title: "寫 bot 負責什麼", how: `${GEAR} › 點 bot › 負責什麼`, tall: false, of: "#bot-sheet"  });
  for (const c of ["duty"]) { b.p.hub[`/owner/agents/a1/${c}`] = () => ({}); b.p.hub[`/owner/channels/${CH}/bots/a1/${c}`] = () => ({}); }
  await b.$(".duties textarea, .duties input").first().fill("排行程、訂票"); await b.$(".duties .primary").click(); await toast(b, "職務存好了"); await snap(b, "room-72-duty-saved", { title: "bot 的職務存好了", how: `${GEAR} › 點 bot › 負責什麼 › 儲存`, tall: false });
});
await scene("settings wide", desk({ answers }), async (b) => { await settings(b); await b.$("#channel-options button").first().waitFor(); await snap(b, "room-80-settings-desk", { title: "電腦上的頻道設定", how: "點右上的頻道設定", tall: false }); });
await done();
