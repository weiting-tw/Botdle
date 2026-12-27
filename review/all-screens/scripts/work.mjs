// 工作: the list of tasks and of what waits for a person, one task, and making a message a task.
import { x, scene, snap, phone, desk, done } from "./base.mjs";
const { until } = x, fine = /Failed to load resource|Failed to fetch|net::ERR|no words for this error/;
const LONG_ONES = ["t-long"]; // names made to be as long as they get: for tests of the layout, not for reading
const works = (p, most) => { const rows = x.works(p, most); for (const id of LONG_ONES) rows.splice(rows.findIndex((r) => r.task_id === id), 1); p.tables.channels = p.tables.channels.filter((c) => c.id !== "c-wide"); for (const t of ["agents", "connectors", "channel_members"]) p.tables[t] = p.tables[t].filter((r) => ![r.id, r.agent_id].includes("a9")); return rows; };
const says = (b, sel, text) => b.$(sel).filter({ hasText: text }).first().waitFor();
const menu = async ({ page, $ }) => { if (!await $("#menu").isVisible()) return; await $("#menu").click(); await page.waitForFunction(() => document.getElementById("sidebar").getBoundingClientRect().x === 0); };
const open = async (b, ready = "#work-groups li") => { await menu(b); await b.$("#work-open").click(); await b.$(ready).first().waitFor(); await b.page.waitForFunction(() => { const r = document.getElementById("sidebar").getBoundingClientRect(); return innerWidth > 700 || r.right <= 0; }); await b.page.evaluate(() => document.activeElement.blur()); };
const work = (name, options, most, walk) => scene(name, phone({ fine, ...options }), async (b) => { b.rows = works(b.p, most); await x.enter(b); await walk(b); });
const WAY = "點左上選單 › 工作", more = (b, id) => b.$(`#work [data-id="${id}"] .work-more`).click();
const task = async (b, id) => { await more(b, id); await b.$("#task-log li + li").first().waitFor(); await until(() => b.$("#task-bot option").count().then((n) => n > 1)); await b.page.evaluate(() => document.activeElement.blur()); };
const away = async (b) => { await b.page.keyboard.press("Escape"); await b.$("dialog[open]").waitFor({ state: "hidden" }); };

// As high as the list needs: under it the conversation scrolls too, which tall: true would unroll as well.
const whole = async (b, ...about) => { const { width, height } = b.page.viewportSize(); await b.page.setViewportSize({ width, height: height + await b.$("#work").evaluate((n) => n.scrollHeight - n.clientHeight) }); await snap(b, ...about); await b.page.setViewportSize({ width, height }); };
await work("list", {}, 0, async (b) => {
  b.rows.push({ ...b.rows.find((r) => r.task_id === "t-failed"), task_id: "t-pick", source_message_id: "m9", title: "把舊文章搬過來", also: [] }); await b.page.reload(); await b.$("#messages .msg").first().waitFor();
  await open(b); await whole(b, "work-01-list", { title: "工作：任務和等你處理的事", how: WAY });
  for (const s of await b.$("#work summary:visible").all()) await s.click();
  await whole(b, "work-02-list-done", { title: "工作：打開完成的任務", how: `${WAY} › 點「30 天內完成 1 件」` });
});
await work("most", {}, 0, async (b) => {
  const { p, rows } = b, like = (id) => rows.find((r) => r.task_id === id), base = like("t-open"), end = like("trip1");
  rows.splice(0, rows.length, ...Array.from({ length: 520 }, (_, i) => ({ ...base, task_id: `o${i}`, source_message_id: `o${i}`, title: `第 ${i + 1} 件事`, state_at: new Date(Date.now() - i * 60000).toISOString() })), ...Array.from({ length: 320 }, (_, i) => ({ ...end, channel_id: base.channel_id, task_id: `d${i}`, source_message_id: `d${i}` })));
  p.rpc.waiting_on_me = Array.from({ length: 120 }, (_, i) => ({ ...p.rpc.waiting_on_me[1], message_id: `w${i}` }));
  await b.page.reload(); await b.$("#messages .msg").first().waitFor(); await open(b); await b.$("#work-most > *").first().waitFor();
  await b.$("#work").evaluate((n) => { n.scrollTop = n.scrollHeight; });
  await snap(b, "work-03-most", { title: "工作：太多了，只列最近的", how: `${WAY} › 捲到最下面（有好幾百件任務時）` });
});
await scene("empty", phone({ fine }), async (b) => { b.p.rpc.task_list = []; b.p.rpc.waiting_on_me = []; await x.enter(b); await open(b, "#work-none button"); await snap(b, "work-04-empty", { title: "工作：還沒有任務", how: WAY }); });
await work("failed list", { answers: (p, req) => /rpc\/(task_list|waiting_on_me)/.test(req.url()) ? [500, { message: "down" }] : x.answer(p, req) }, 0, async (b) => { await open(b, "#work-none .error"); await snap(b, "work-05-unread", { title: "工作：讀不到", how: `${WAY}，伺服器出問題時` }); });
await work("task review", {}, 0, async (b) => { await open(b); await task(b, "t-review"); await snap(b, "work-10-task-review", { title: "任務細節：等你確認", how: `${WAY} › 點任務右邊的 ⋯` }); });
await work("task blocked", {}, 0, async (b) => { await open(b); await task(b, "t-blocked"); await snap(b, "work-11-task-blocked", { title: "任務細節：bot 卡住，等你回答", how: `${WAY} › 點「卡住」的任務右邊的 ⋯` }); });
await work("task failed", {}, 0, async (b) => { await open(b); await task(b, "t-failed"); await snap(b, "work-12-task-failed", { title: "任務細節：bot 沒做完", how: `${WAY} › 點逾時的任務右邊的 ⋯` }); });
const LOG = [["added", null, "open", 1, null], ["given", "open", "open", 1, null], ["claimed", "open", "doing", null, "a2"], ["progress", "doing", "doing", null, "a2", "找到兩家了，還差一家"], ["blocked", "doing", "blocked", null, "a2", "不知道要坐哪一班"], ["waiting_moved", "blocked", "blocked", null, null], ["returned", "blocked", "doing", 1, null, "坐早上八點那班"], ["edited", "doing", "doing", 1, null], ["expired", "doing", "open", null, null], ["claimed", "open", "doing", null, "a2"], ["released", "doing", "open", null, null], ["claimed", "open", "doing", null, "a2"], ["handed_in", "doing", "review", null, "a2"], ["returned", "review", "open", 1, null], ["confirm_moved", "open", "open", null, null], ["done", "open", "done", 1, null]];
await work("task log", {}, 0, async (b) => {
  b.p.rpc.task_history = LOG.map(([kind, from_state, to_state, person, by_agent_id, note = null], i) => ({ at: new Date(Date.now() - (20 - i) * 1500000).toISOString(), kind, from_state, to_state, by_user_id: person ? x.U : null, by_agent_id, agent_id: "a2", reason_code: null, note }));
  await open(b); await task(b, "t-doing"); await snap(b, "work-13-task-log", { title: "任務細節：進行中，變動紀錄的每一種句子", how: `${WAY} › 點進行中的任務右邊的 ⋯ › 捲到最下面` });
});
await work("task theirs", {}, 0, async (b) => {
  b.p.hub["/owner/bootstrap"] = () => ({ workspace: { id: "ws1", name: "小安的工作區", owner_id: "u2" } }); for (const m of b.p.tables.workspace_members) m.role = m.user_id === "u2" ? "owner" : "member";
  Object.assign(b.rows.find((r) => r.task_id === "t-blocked"), { added_by_user_id: "u2", confirm_user_id: "u2" });
  await b.page.reload(); await b.$("#messages .msg").first().waitFor(); await open(b); await more(b, "t-blocked"); await b.$("#task-log li + li").first().waitFor();
  await snap(b, "work-14-task-theirs", { title: "任務細節：別人的任務在等你", how: `${WAY} › 點別人加入、在等你回答的任務右邊的 ⋯` });
});
await work("task edit", {}, 0, async (b) => {
  await open(b); await task(b, "t-review"); await b.$("#task-name").fill(""); await b.$("#task-goal").selectOption("new"); await b.$("#task-save").click(); await says(b, "#task-msg", "要有標題");
  await snap(b, "work-15-task-edit-error", { title: "任務細節：標題空白、要新增目標", how: `${WAY} › ⋯ › 清掉標題、目標選「新增目標…」› 儲存` });
  await b.$("#task-name").fill("排三天兩夜的行程"); await b.$("#task-save").click(); await says(b, "#task-msg", "新目標要有名稱");
  await b.$("#task-goal").selectOption(""); b.p.hub["/owner/tasks/t-review/edit"] = (q) => Object.assign(b.rows.find((r) => r.task_id === "t-review"), { title: q.title, goal_id: null, goal_name: null });
  await b.$("#task-save").click(); await says(b, "#toast", "存好了"); await snap(b, "work-16-task-saved", { title: "任務細節：存好了", how: `${WAY} › ⋯ › 改標題 › 儲存` });
});
await work("act", { answers: (p, req) => /\/decide$/.test(req.url()) && p.down ? [500, { message: "down" }] : x.answer(p, req) }, 0, async (b) => {
  await open(b); b.p.down = true; const back = b.$('#work [data-id="t-review"] [data-do=return]'); await back.click(); await says(b, "#toast", "沒有成功");
  await snap(b, "work-17-act-failed", { title: "工作：按「完成」或「退回」沒有成功", how: `${WAY} › 退回，伺服器出問題時` });
  b.p.down = false; await b.$("#toast").waitFor({ state: "hidden" });
  b.p.hub["/owner/tasks/t-review/decide"] = () => Object.assign(b.rows.find((r) => r.task_id === "t-review"), { state: "open", reason_code: "connector_offline", agent_id: null, agent_handle: null });
  await back.click(); await says(b, "#toast", "放回待認領"); await snap(b, "work-18-returned", { title: "工作：退回了，但原來的 bot 接不了", how: `${WAY} › 退回，bot 剛好離線` });
});
await work("gone", { answers: (p, req) => /rpc\/task_history/.test(req.url()) ? [400, { message: "task not found" }] : x.answer(p, req) }, 0, async (b) => { await open(b); await more(b, "t-review"); await says(b, "#toast", "看不到了"); await snap(b, "work-19-gone", { title: "這個任務看不到了", how: `${WAY} › 點 ⋯，任務的頻道剛好被刪掉` }); });
await work("add", {}, 0, async (b) => {
  const press = async () => { await x.settled(b.$); await b.$('#messages [data-id="m5"]').scrollIntoViewIfNeeded(); await b.page.waitForTimeout(200); await b.$('#messages [data-id="m5"] .more-btn').click(); await b.$("#msg-menu button").press("Enter"); await b.$("#task-add-sheet").waitFor(); await until(() => b.$("#task-add-bot option").count().then((n) => n > 2)); };
  await press(); await b.page.evaluate(() => document.activeElement.blur()); await snap(b, "work-20-add", { title: "把訊息加入任務", how: "點訊息下面的 ⋯ › 加入任務" });
  await b.$("#task-add-goal").selectOption("new"); await b.$("#task-add-go").click(); await says(b, "#task-add-msg", "新目標要有名稱"); await snap(b, "work-21-add-goal", { title: "把訊息加入任務：新增目標，還沒填名稱", how: "加入任務 › 目標選「新增目標…」› 加入" });
  await b.$("#task-add-goal").selectOption(""); await b.$("#task-add-title").fill(""); await b.$("#task-add-go").click(); await says(b, "#task-add-msg", "要有標題"); await snap(b, "work-22-add-no-title", { title: "把訊息加入任務：沒有標題", how: "加入任務 › 清掉標題 › 加入" });
  b.p.hub["/owner/tasks"] = () => [500, { message: "down" }]; await b.$("#task-add-title").fill("訂科博館的票"); await b.$("#task-add-go").click(); await says(b, "#task-add-msg", "沒有加入"); await snap(b, "work-23-add-failed", { title: "把訊息加入任務：沒有加入", how: "加入任務 › 加入，伺服器出問題時" });
  const made = (extra) => (q) => { const row = { ...b.rows.find((r) => r.task_id === "t-open"), task_id: "t-new", title: q.title, source_message_id: q.message_id, goal_id: null, goal_name: null, agent_id: q.agent_id, agent_handle: q.agent_id && "coder", ...extra }; if (!b.rows.some((r) => r.task_id === "t-new")) b.rows.push(row); return { ...row, duplicate: false }; };
  b.p.hub["/owner/tasks"] = made(); await b.$("#task-add-bot").selectOption("a2"); await b.$("#task-add-go").click(); await says(b, "#toast", "交給"); await snap(b, "work-24-added-given", { title: "已加入任務，交給 bot", how: "加入任務 › 交給選一個 bot › 加入" });
  await b.$('#messages [data-id="m5"] .more-btn').click(); await says(b, "#msg-menu", "打開任務"); await b.$("#toast").waitFor({ state: "hidden" }); await snap(b, "work-25-menu-open", { title: "已經是任務的訊息的選單", how: "點訊息下面的 ⋯" });
});
await work("had", {}, 0, async (b) => {
  await x.settled(b.$); await b.$('#messages [data-id="m5"]').scrollIntoViewIfNeeded(); await b.page.waitForTimeout(200); await b.$('#messages [data-id="m5"] .more-btn').click(); await b.$("#msg-menu button").press("Enter"); await b.$("#task-add-sheet").waitFor();
  b.p.hub["/owner/tasks"] = () => ({ ...b.rows.find((r) => r.task_id === "t-doing"), duplicate: true }); await b.$("#task-add-go").click(); await says(b, "#toast", "已經是任務了"); await snap(b, "work-26-add-had", { title: "這則已經是任務了", how: "加入任務 › 加入，別人剛好先加了" });
});
await work("added", {}, 0, async (b) => {
  await x.settled(b.$); await b.$('#messages [data-id="m5"]').scrollIntoViewIfNeeded(); await b.page.waitForTimeout(200); await b.$('#messages [data-id="m5"] .more-btn').click(); await b.$("#msg-menu button").press("Enter"); await b.$("#task-add-sheet").waitFor();
  b.p.hub["/owner/tasks"] = (q) => ({ ...b.rows.find((r) => r.task_id === "t-open"), task_id: "t-new", source_message_id: q.message_id, title: q.title, duplicate: false }); await b.$("#task-add-go").click(); await says(b, "#toast", "已加入任務"); await snap(b, "work-27-added", { title: "已加入任務", how: "加入任務 › 加入" });
});
await scene("locked", phone({ fine }), async (b) => {
  x.busy(b.p); b.p.tables.channels[0].e2e = true; await x.enter(b); await b.$('#messages [data-id="m5"]').scrollIntoViewIfNeeded(); await b.$('#messages [data-id="m5"] .more-btn').click(); await b.$("#msg-menu small").waitFor();
  await snap(b, "work-28-locked", { title: "🔒 頻道的訊息不能加入任務", how: "在 🔒 頻道點訊息下面的 ⋯" });
});
await scene("nobot", phone({ fine }), async (b) => {
  const rows = works(b.p, 0); rows[0].also = []; b.p.tables.channel_members = b.p.tables.channel_members.filter((m) => m.agent_id === "a1" || m.kind === "human"); await x.enter(b); await open(b); await more(b, "t-review"); await b.$("#task-log li + li").first().waitFor(); await says(b, "#task-bot", "沒有別的 bot");
  await snap(b, "work-29-task-nobot", { title: "任務細節：沒有別的 bot 可以改交", how: `${WAY} › ⋯，頻道裡只有一個 bot` });
});
await scene("desk", desk({ fine }), async (b) => { works(b.p, 0); await x.enter(b); await open(b); await snap(b, "work-01-list-desk", { title: "工作：任務和等你處理的事", how: "點左邊的「工作」" }); });
await done();
