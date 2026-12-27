// Bots: adding one, its window with four tabs, updating, its duty, face and picture.
import { x, scene, snap as picture, phone, desk, done } from "./base.mjs";
const { U, enter, pick, until, HUB, PLAN } = x;
const OPEN = "點左上選單 › 在 bot 名單點這個 bot";
const NEW = "點左上選單 › 新增 bot";
const fine = { fine: /./ };

const WS = "ws1", CH = "c-general", iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString(); // as in browser.mjs
// The bot's window has a height of its own (700px at most), whatever the screen: for the picture it gets as high as what is in it.
const snap = async (b, ...more) => {
  const high = (on) => b.page.evaluate((on) => { const s = document.getElementById("bot-sheet"), n = document.getElementById("bot-body"), over = n.scrollHeight - n.clientHeight; if (!s.open || on && over < 2) return 0; s.style.maxHeight = on ? "none" : ""; s.style.height = on ? `${s.offsetHeight + over}px` : ""; return s.offsetHeight; }, on);
  const size = b.page.viewportSize(), h = await high(true); if (h > size.height - 60) await b.page.setViewportSize({ width: size.width, height: h + 60 });
  await b.$("#bot-body").evaluate((n) => { n.scrollTop = 0; });
  await b.$("#connect-prompt").evaluate((n) => { n.style.maxHeight = "none"; }); // the text to paste scrolls in a box of its own: whole in the picture
  await picture(b, ...more);
  if (h) { await high(false); await b.page.setViewportSize(size); }
};
// ---- helpers ----
const unfolded = async (b, name, more) => { await b.page.evaluate(() => { for (const n of document.querySelectorAll("dialog[open] .learn-more")) n.open = true; }); await snap(b, name, more); await b.page.evaluate(() => { for (const n of document.querySelectorAll("dialog[open] .learn-more")) n.open = false; }); };
const old = { last_heartbeat_at: iso(90000), last_poll_at: iso(90000), status: "offline" };
const menu = async ({ $ }) => { if (await $("body.side-drawer:not(.menu-open)").count()) await $("#menu").click(); };
const quiet = ({ $ }) => $("#toast").waitFor({ state: "hidden" });
const said = async ({ $ }, words) => { await $("#toast").filter({ hasText: words }).waitFor(); };
const again = ({ page }) => page.evaluate(() => { window.dispatchEvent(new Event("focus")); });
const openAdd = async (b) => { await enter(b); await menu(b); await b.$("#add-open").click(); await b.$("#pick-code").waitFor(); };
const coder = (p) => p.tables.agents[1], line = (p) => p.tables.connectors[1];
// The hub's roster of the open channel, which the first tab reads.
const roster = (p, more = {}) => { p.rpc.channel_roster = p.tables.channel_members.filter((m) => m.agent_id).map((m) => ({ agent_id: m.agent_id, connection: { replies: "at_once" }, owner: { user_id: U }, last_seen_at: iso(3), human_only: false, open_task_count: 0, open_tasks: [], ...more })); };
const second = (p) => p.tables.workspace_members.push({ user_id: "u2", workspace_id: WS, role: "member", display_name: "阿明" });
// Someone else's workspace, where this person is only a member.
const guest = (p) => {
  p.tables.workspace_members[0].role = "member"; p.tables.workspace_members.push({ user_id: "u2", workspace_id: WS, role: "owner", display_name: "阿明" });
  p.hub["/owner/bootstrap"] = () => ({ workspace: { id: WS, name: "阿明的工作區", owner_id: "u2" } });
  for (const a of p.tables.agents) a.created_by = "u2";
};
const openBot = async (b, name = "Coder") => { await enter(b); await menu(b); await pressBot(b, name); };
const pressBot = async ({ $ }, name = "Coder") => { await $("#bots li.bot").filter({ hasText: name }).click(); await $("#bot-page-state .facts").waitFor({ state: "attached" }); await until(async () => !(await $("#bot-page-state").innerText()).includes("載入中")); };
const tab = async ({ $ }, id) => { await $(`#bot-tab-${id}`).click(); await $(`#bot-page-${id}`).waitFor(); };
// One bot in one state, its first tab.
const state = (name, no, title, how, prepare, more = {}) => scene(`state ${name}`, phone(fine), async (b) => {
  roster(b.p); prepare(b.p); await openBot(b); if (more.wait) await b.$(more.wait).first().waitFor();
  if (more.unfold) await b.$("#bot-page-state details").evaluateAll((all) => all.forEach((n) => { n.open = true; }));
  await snap(b, `bot-${no}-${name}`, { title, how: `${OPEN}${how ? `（${how}）` : ""}` });
});

// ---- adding a bot ----
await scene("add pick", phone(fine), async (b) => {
  await openAdd(b); await snap(b, "bot-01-add-pick", { title: "新增 bot：選接法", how: NEW });
  await b.$("#pick-code").click(); await b.$("#connect-name").waitFor();
  await snap(b, "bot-03-add-name", { title: "新增 bot：取名字（空白）", how: `${NEW} › 能跑指令的 agent` });
  await b.$("#connect-name").fill("Orca");
  for (const box of await b.$("#connect-channels input:checked").all()) await box.uncheck();
  await b.$("#connect-submit").click(); await b.$("#connect-msg:not(:empty)").waitFor();
  await snap(b, "bot-04-add-name-no-channel", { title: "新增 bot：沒勾頻道", how: `${NEW} › 能跑指令的 agent › 填名稱，一個頻道都不勾 › 下一步` });
  await b.$("#connect-channels input").first().check();
  b.p.hub["/owner/connect"] = () => [400, { message: "handle must match ^[a-z0-9]" }];
  await b.$("#connect-submit").click(); await b.$("#connect-msg", { hasText: "沒有產生成功" }).waitFor();
  await snap(b, "bot-05-add-name-failed", { title: "新增 bot：沒有產生成功", how: `${NEW} › 能跑指令的 agent › 下一步，伺服器不接受這個名字` });
});
await scene("add paused", phone(fine), async (b) => {
  b.p.tables.channels[0].paused_at = iso(60); await openAdd(b);
  await snap(b, "bot-02-add-pick-paused", { title: "新增 bot：頻道暫停時", how: `頻道已暫停時，${NEW}` });
});
const code = (p, more = {}) => { p.hub["/owner/connect"] = (a) => ({ agent: { handle: a.handle, display_name: a.display_name }, connect_code: "bdd_sample0000code", expires_at: iso(-1800), ...more }); };
const waiting = async (b, name = "Orca", more) => {
  code(b.p, more); await openAdd(b); await b.$("#pick-code").click(); await b.$("#connect-name").fill(name);
  if (!more?.joins_existing) b.p.tables.agents.push({ ...coder(b.p), id: "orca", handle: "orca", display_name: name });
  await b.$("#connect-submit").click(); await b.$("#connect-copy-prompt").waitFor();
  if (!more?.joins_existing) await b.$("#connect-cancel").waitFor();
};
const WAIT = `${NEW} › 能跑指令的 agent › 填名稱 › 下一步`;
await scene("add waiting", phone(fine), async (b) => {
  await waiting(b); await snap(b, "bot-06-wait-prompt", { title: "等 bot 連上：貼一段話給它", how: WAIT });
  await b.$("#connect-copy-prompt").click(); await b.$("#connect-copy-prompt.done").waitFor(); await said(b, "已複製");
  await snap(b, "bot-07-wait-copied", { title: "等 bot 連上：已複製", how: `${WAIT} › 複製這段話` }); await quiet(b);
  await b.$("#way-cmd-tab").click();
  for (const [no, value, name, title] of [["08", "", "cmd", "只連上"], ["09", "--hermes --autostart", "cmd-hermes", "Hermes"], ["10", "--echo", "cmd-echo", "echo 測試"]]) {
    await b.$("#connect-run").selectOption(value);
    await snap(b, `bot-${no}-wait-${name}`, { title: `等 bot 連上：自己跑指令（${title}）`, how: `${WAIT} › 自己跑指令 › 那台機器上跑的是：${title}` });
  }
  await b.$("#connect-run").selectOption("--claude --interval 10 --autostart"); await b.$("#way-prompt-tab").click();
  await snap(b, "bot-11-wait-prompt-run", { title: "等 bot 連上：選過程式後，要貼的那段話", how: `${WAIT} › 自己跑指令 › 選 Claude Code › 回到「貼一段話給它」` });
});
await scene("add joins", phone(fine), async (b) => {
  Object.assign(line(b.p), old); await waiting(b, "Coder", { joins_existing: true });
  await snap(b, "bot-12-wait-joins", { title: "等 bot 連上：名字和現有的 bot 一樣", how: `${NEW} › 能跑指令的 agent › 填已經有的名字 › 下一步` });
});
await scene("add expired", phone(fine), async (b) => {
  await waiting(b, "Orca", { expires_at: iso(1) }); await again(b); await b.$("#connect-status.bad").waitFor();
  await snap(b, "bot-13-wait-expired", { title: "連線碼過期了", how: `${WAIT}，30 分鐘內沒有人用這組碼` });
});
const joined = (p, more) => p.tables.connectors.push({ ...line(p), id: "k-orca", agent_id: "orca", paired_at: iso(), last_poll_at: iso(), last_heartbeat_at: iso(), ...more });
await scene("add idle", phone(fine), async (b) => {
  await waiting(b); joined(b.p, { last_poll_at: null, last_heartbeat_at: null }); await again(b); await b.$("#connect-status.warn").waitFor();
  await snap(b, "bot-14-add-not-started", { title: "bot 拿到連線碼，但程式沒跑", how: `${WAIT}，bot 用了這組碼但還沒啟動` }); await unfolded(b, "bot-14-add-not-started-open", { title: "bot 拿到連線碼，但程式沒跑", how: `${WAIT}，bot 用了這組碼但還沒啟動` });
  await b.$("#connect-status .learn-more").evaluate((n) => { n.open = false; });
  await b.$('#connect-status [data-kind="hermes"]').click(); await snap(b, "bot-14-add-not-started-hermes", { title: "還沒啟動：選 Hermes", how: `${WAIT}，bot 還沒啟動 › Hermes` });
  await b.$('#connect-status [data-kind="other"]').click(); await snap(b, "bot-14-add-not-started-other", { title: "還沒啟動：選其他", how: `${WAIT}，bot 還沒啟動 › 其他` });
});
await scene("add idle desk", desk(fine), async (b) => {
  await waiting(b); joined(b.p, { last_poll_at: null, last_heartbeat_at: null }); await again(b); await b.$("#connect-status.warn").waitFor();
  await snap(b, "bot-14-add-not-started-desk", { title: "bot 還沒啟動（電腦）", how: `${WAIT}，bot 還沒啟動` });
});
await scene("add connected", phone(fine), async (b) => {
  await waiting(b); joined(b.p); await again(b); await b.$("#connect-status.ok").waitFor(); await b.page.waitForTimeout(1500);
  await snap(b, "bot-15-add-connected", { title: "bot 連上了", how: `${WAIT}，bot 用這組碼連上` });
  await b.$("#connect-status .wide").click(); await until(async () => await b.$("#body").inputValue());
  await snap(b, "bot-16-greeting", { title: "幫你寫好的第一句話", how: `bot 連上後 › 去 #general 打招呼` });
});
await scene("add online toast", phone(fine), async (b) => {
  await waiting(b); await b.$("#connect-done").click(); await b.$("#add-sheet").waitFor({ state: "hidden" });
  joined(b.p); await again(b); await said(b, "連上了"); await b.page.waitForTimeout(1200);
  await snap(b, "bot-17-online-toast", { title: "視窗關著時，bot 連上的提示", how: `${WAIT} › 先關掉，之後 bot 連上` });
});
await scene("add mcp done", phone(fine), async (b) => {
  await waiting(b); b.p.rpc.channel_roster = [{ agent_id: "orca", connection: { kind: "mcp" } }];
  joined(b.p, { capabilities: ["mcp"], version: "mcp" }); await again(b); await b.$("#connect-schedule-copy").waitFor(); await until(async () => (await b.$("#connect-help").innerText()).length); await b.page.waitForTimeout(1500);
  await snap(b, "bot-18-add-mcp-connected", { title: "bot 用 MCP 連上了", how: `${WAIT}，bot 用 MCP 連上` });
});
await scene("add mcp page", phone(fine), async (b) => {
  await openAdd(b); await b.$("#pick-mcp").click(); await b.$("#mcp-schedule-copy").waitFor();
  await snap(b, "bot-19-mcp", { title: "用 MCP 連", how: `${NEW} › 用 MCP 連` }); await unfolded(b, "bot-19-mcp-open", { title: "用 MCP 連", how: `${NEW} › 用 MCP 連` });
  await b.page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true }); document.execCommand = () => false; });
  await b.$("#mcp-copy").click(); await b.$("#toast").waitFor();
  await snap(b, "bot-20-copy-failed", { title: "複製不了", how: `${NEW} › 用 MCP 連 › 複製網址，瀏覽器不准複製` });
});

// ---- a pairing code ----
const PAIR = `${NEW} › 我手上有配對碼`;
const pairing = async (b, info) => {
  b.p.hub["/owner/pair/lookup"] = () => ({ requested_name: "Helper", requested_mode: "polling", capabilities: ["session_wake", "files"], connector_version: "botdle-py/0.12.0", expires_at: iso(-600), ...info });
  await openAdd(b); await b.$("#pick-pair").click(); await b.$("#pair-code").waitFor();
};
const look = async (b) => { await b.$("#pair-code").fill("ABCD-EFGH"); await b.$("#pair-lookup button").click(); };
await scene("pair errors", phone(fine), async (b) => {
  await pairing(b); await snap(b, "bot-21-pair", { title: "用配對碼", how: PAIR });
  b.p.hub["/owner/pair/lookup"] = () => [404, { message: "code not found or expired" }];
  await look(b); await b.$("#pair-msg:not(:empty)").waitFor(); await snap(b, "bot-22-pair-not-found", { title: "找不到配對碼", how: `${PAIR} › 輸入錯的碼 › 查詢` });
  b.p.hub["/owner/pair/lookup"] = () => [429, { message: "too many wrong codes" }];
  await look(b); await b.$("#pair-msg", { hasText: "10 分鐘" }).waitFor(); await snap(b, "bot-23-pair-blocked", { title: "配對碼輸錯太多次", how: `${PAIR} › 連續輸錯 › 查詢` });
});
await scene("pair review", phone(fine), async (b) => {
  await pairing(b); await look(b); await b.$("#pair-review").waitFor(); await snap(b, "bot-24-pair-review", { title: "核對要接的 bot", how: `${PAIR} › 輸入配對碼 › 查詢` }); await unfolded(b, "bot-24-pair-review-open", { title: "核對要接的 bot", how: `${PAIR} › 輸入配對碼 › 查詢` });
  b.p.hub["/owner/pair/approve"] = () => [500, { message: "internal error" }];
  await b.$("#pair-approve").click(); await b.$("#pair-msg", { hasText: "核准失敗" }).waitFor(); await snap(b, "bot-26-pair-approve-failed", { title: "核准失敗", how: `${PAIR} › 查詢 › 核准，伺服器出錯` });
  b.p.hub["/owner/pair/approve"] = () => ({ agent: { handle: "helper" } });
  await b.$("#pair-approve").click(); await b.$("#pair-msg", { hasText: "已核准" }).waitFor(); await snap(b, "bot-27-pair-approved", { title: "已核准", how: `${PAIR} › 查詢 › 核准` });
});
await scene("pair deny", phone(fine), async (b) => {
  await pairing(b, { requested_name: null, capabilities: [] }); await look(b); await b.$("#pair-review").waitFor(); await snap(b, "bot-25-pair-review-unnamed", { title: "核對要接的 bot：什麼都沒寫的", how: `${PAIR} › 輸入配對碼 › 查詢，對方沒寫名稱和能力` });
  b.p.hub["/owner/pair/cancel"] = () => [500, { message: "internal error" }];
  await b.$("#pair-cancel").click(); await b.$("#pair-msg", { hasText: "沒有拒絕成功" }).waitFor();
  b.p.hub["/owner/pair/cancel"] = () => ({ cancelled: true });
  await b.$("#pair-cancel").click(); await b.$("#pair-msg", { hasText: "已拒絕" }).waitFor(); await snap(b, "bot-28-pair-denied", { title: "已拒絕配對", how: `${PAIR} › 查詢 › 拒絕` });
  await look(b); await b.$("#pair-review").waitFor(); b.p.hub["/owner/pair/cancel"] = () => ({ cancelled: false });
  await b.$("#pair-cancel").click(); await b.$("#pair-msg", { hasText: "失效" }).waitFor(); await snap(b, "bot-29-pair-gone", { title: "配對碼已經失效", how: `${PAIR} › 查詢 › 拒絕，這組碼已在別處處理過` });
});
await scene("pair elsewhere", phone(fine), async (b) => {
  guest(b.p); await b.page.goto(`${x.home}?pair=ABCD-EFGH`); await b.$("#ask").waitFor();
  await snap(b, "bot-30-pair-elsewhere", { title: "在別人的工作區不能連接 bot", how: "以一般成員身分打開 bot 給的配對連結" });
});

// ---- the built-in echo ----
await scene("echo", phone(fine), async (b) => {
  b.p.hub["/owner/hosted-echo"] = () => [500, { message: "internal error" }]; await openAdd(b); await b.$("#add-hosted-echo").click(); await b.$("#toast").waitFor();
  await snap(b, "bot-31-echo-failed", { title: "echo 沒有加成功", how: `${NEW} › 先用 echo 試試，伺服器出錯` }); await quiet(b);
  b.p.hub["/owner/hosted-echo"] = () => ({ created: true }); await b.$("#add-hosted-echo").click(); await said(b, "建好了");
  await snap(b, "bot-32-echo-created", { title: "echo 建好了", how: `${NEW} › 先用 echo 試試` }); await quiet(b);
  b.p.hub["/owner/hosted-echo"] = () => ({ created: false }); await menu(b); await b.$("#add-open").click(); await b.$("#add-hosted-echo").click(); await said(b, "加進這個頻道");
 
});

// ---- the list of bots, every state at once ----
await scene("list", phone(fine), async (b) => {
  const { p } = b, bot = coder(p), conn = line(p), was = { version: "botdle-py/0.11.0" };
  const kinds = { "在線的": {}, "睡著的": old, "金鑰失效的": { self_status: "model_auth_failed" }, "忙碌的": { self_status: "busy" }, "回應慢的": { last_heartbeat_at: iso(150), last_poll_at: iso(150) }, "只聽真人的": {}, "要更新的": was, "沒連過的": null, "沒啟動的": { last_heartbeat_at: null, last_poll_at: null },
    "用 MCP 的": { capabilities: ["mcp"], last_heartbeat_at: iso(900), last_poll_at: iso(900) }, "定時來的": { version: "cloud", last_heartbeat_at: iso(900), last_poll_at: iso(900) }, "太久沒來的": { version: "cloud", last_heartbeat_at: iso(90000), last_poll_at: iso(90000) }, "撤銷的": { status: "revoked" }, "方案暫停的": {}, "有訊息在等的": old };
  const all = Object.keys(kinds);
  p.tables.agents = all.map((display_name, i) => ({ ...bot, id: `b${i}`, handle: `bot-${i + 1}`, display_name, human_only: display_name === "只聽真人的", plan_pause: display_name === "方案暫停的" ? "rate" : null }));
  p.tables.connectors = all.flatMap((name, i) => kinds[name] ? [{ ...conn, id: `kb${i}`, agent_id: `b${i}`, version: "botdle-py/0.13.0", ...kinds[name] }] : []);
  p.tables.delivery_events = [1, 2].map((i) => ({ id: `d${i}`, message_id: "m1", channel_id: CH, workspace_id: WS, connector_id: "kb14", state: "dispatched", created_at: iso(60), updated_at: iso(60) }));
  await enter(b); await menu(b); await until(async () => await b.$("#bots li.bot").count() === all.length);
  await b.page.setViewportSize({ width: 390, height: 1000 });
  await snap(b, "bot-33-list", { title: "bot 名單：每一種狀態", how: "點左上選單，看 bot 名單", of: "#sidebar" });
});

// ---- the first tab ----
await scene("card in chat", phone(fine), async (b) => {
  coder(b.p).duty = "寫程式、修錯誤"; b.p.tables.agents[0].duty = "查資料"; b.p.tables.channel_members[0].duty = "排行程、訂票";
  roster(b.p); await enter(b); await b.$("#messages .face-btn").first().click(); await b.$("#bot-page-state .facts li").first().waitFor(); await until(async () => !(await b.$("#bot-page-state").innerText()).includes("載入中"));
  await snap(b, "bot-34-state-online", { title: "bot 的狀態：在線，寫好負責什麼", how: "在對話裡點 bot 的臉或名字" });
});
await state("busy", "35", "bot 的狀態：忙碌中，有未完成任務", "正在處理訊息", (p) => { coder(p).duty = "寫程式、修錯誤"; line(p).self_status = "busy"; roster(p, { open_task_count: 2, open_tasks: [{ title: "整理報價", state: "open" }, { title: "訂會議室", state: "timeout" }], connection: { replies: "when_it_checks", checks_every_seconds: 3600 } }); });
await state("asleep", "36", "bot 的狀態：睡著了，有訊息在等", "它的程式停了", (p) => { Object.assign(line(p), old); p.tables.delivery_events = [1, 2].map((i) => ({ id: `d${i}`, message_id: "m1", channel_id: CH, workspace_id: WS, connector_id: "k2", state: "dispatched", created_at: iso(60), updated_at: iso(60) })); });
await state("auth", "37", "bot 的狀態：模型認證失敗", "它的模型 API key 失效", (p) => { line(p).self_status = "model_auth_failed"; });
await state("not-started", "38", "bot 的狀態：還沒啟動", "拿到憑證但沒啟動", (p) => { Object.assign(line(p), { last_heartbeat_at: null, last_poll_at: null }); roster(p, { last_seen_at: null }); });
await state("visitor", "39", "bot 的狀態：定時來收", "不在電腦上常駐的 bot", (p) => { Object.assign(line(p), { version: "cloud", last_heartbeat_at: iso(900), last_poll_at: iso(900) }); roster(p, { connection: { replies: "when_it_checks", checks_every_seconds: 3600 } }); });
await state("visitor-late", "40", "bot 的狀態：很久沒來收", "定時來的 bot 太久沒來", (p) => { Object.assign(line(p), { version: "cloud", last_heartbeat_at: iso(90000), last_poll_at: iso(90000) }); });
await state("visitor-never", "41", "bot 的狀態：定時來的，還沒來過", "定時來的 bot 還沒啟動", (p) => { Object.assign(line(p), { version: "cloud", last_heartbeat_at: null, last_poll_at: null }); roster(p, { last_seen_at: null }); });
await state("mcp", "42", "bot 的狀態：用 MCP 連", "用 MCP 連的 bot", (p) => { Object.assign(line(p), { capabilities: ["mcp"], version: "mcp", last_heartbeat_at: iso(900), last_poll_at: iso(900) }); roster(p, { connection: { replies: "when_it_runs" } }); });
await state("hosted-down", "43", "bot 的狀態：內建的 echo 沒有回應", "內建的 echo 暫時停了", (p) => { Object.assign(coder(p), { handle: "echo" }); Object.assign(line(p), { ...old, capabilities: ["hosted"], version: "hosted" }); roster(p, { last_seen_at: iso(90000) }); });
await state("revoked", "44", "bot 的狀態：已撤銷", "撤銷過連線", (p) => { line(p).status = "revoked"; roster(p, { connection: { replies: "not_connected" }, last_seen_at: iso(90000) }); });
await state("never", "45", "bot 的狀態：還沒連上，也不在這個頻道", "新增後還沒連上", (p) => { p.tables.connectors.pop(); p.tables.channel_members.pop(); });
await state("paused-rate", "46", "bot 的狀態：發太多訊息，先暫停", "一小時內發太多訊息", (p) => { coder(p).plan_pause = "rate"; });
await state("paused-quota", "47", "bot 的狀態：這個月的額度用完", "訊息額度用完", (p) => { coder(p).plan_pause = "quota"; });
await state("paused-choice", "48", "bot 的狀態：方案放不下", "方案能留的 bot 選了別的", (p) => { coder(p).plan_pause = "choice"; });
await state("paused-connections", "49", "bot 的狀態：同時在線的 bot 滿了", "方案的在線數量用完", (p) => { coder(p).plan_pause = "connections"; Object.assign(line(p), old); });
await state("limits", "50", "bot 的狀態：有事情被關掉", "在權限關掉過", (p) => { p.tables.bot_permission_blocks = [["bot_owner", "wake_bots", null], ["workspace", "attach_files", CH]].map(([layer, action, channel_id]) => ({ agent_id: "a2", workspace_id: WS, layer, action, channel_id })); }, { wait: ".limits" });
await state("unread", "51", "bot 的狀態：讀不到目前狀況", "伺服器出錯", (p) => { p.rpc.channel_roster = () => [500, { message: "internal error" }]; });
await scene("state member", phone(fine), async (b) => {
  const { p } = b; guest(p); Object.assign(coder(p), { audience: "owner", human_only: true }); roster(p, { owner: { user_id: "u2" } }); await openBot(b);
  await snap(b, "bot-52-state-member", { title: "別人的 bot：只聽主人和真人", how: `以一般成員身分，${OPEN}` });
});
await scene("state member open", phone(fine), async (b) => {
  const { p } = b; guest(p); Object.assign(coder(p), { audience: "members" }); Object.assign(line(p), { version: "botdle-py/0.11.0" }); roster(p, { owner: { user_id: "u2" } }); await openBot(b); await b.$(".fix.update").waitFor();
  await snap(b, "bot-53-state-member-update", { title: "別人的 bot：成員都能叫，有新版", how: `以一般成員身分，${OPEN}` });
});

// ---- updating ----
const caps = (...list) => (p) => { Object.assign(line(p), { version: "botdle-py/0.11.0", capabilities: ["os:macos", ...list] }); };
const box = { wait: ".fix.update", unfold: true };
await state("update-auto", "54", "更新：會自己更新", "有新版，它會自己更新", caps("update_command", "auto_update"), box);
await state("update-auto-asleep", "55", "更新：上線後會自己更新", "有新版，但它睡著了", (p) => { caps("update_command", "auto_update")(p); Object.assign(line(p), old); }, box);
await state("update-old", "56", "更新：舊版，不會自己更新", "連線程式是舊版", (p) => { caps()(p); line(p).capabilities = ["os:linux"]; }, box);
await state("update-old-asleep", "57", "更新：舊版，而且睡著了", "連線程式是舊版，又不在線", (p) => { caps()(p); line(p).capabilities = []; Object.assign(line(p), old); }, box);
await state("update-off", "58", "更新：自動更新被關掉", "自動更新關著", caps("update_command", "update_manual:off"), box);
await state("update-tool", "59", "更新：電腦缺檢查簽章的工具", "電腦的 OpenSSH 太舊", caps("update_command", "update_manual:tool"), box);
await state("update-clone", "60", "更新：從 git clone 執行", "用 git clone 執行", caps("update_command", "update_manual:clone"), box);
await state("update-elsewhere", "61", "更新：沒有裝在 ~/.botdle", "裝在別的資料夾", caps("update_command", "update_manual:elsewhere"), box);
await state("update-windows", "62", "更新：Windows", "在 Windows 上執行", (p) => { caps()(p); line(p).capabilities = ["os:windows"]; }, box);
await state("update-connect", "63", "更新：用 connect 直接啟動", "用 connect 啟動", caps("update_command", "update_manual:connect"), box);
await state("update-start", "64", "更新失敗：新版起不來", "新版沒有換成功", caps("update_command", "auto_update", "update_failed:0.13.0:start"), box);
await state("update-signature", "65", "更新失敗：沒通過簽章檢查", "下載到的新版有問題", caps("update_command", "auto_update", "update_failed:0.13.0:signature"), box);
await state("update-download", "66", "更新失敗：抓不到新版", "連續幾次抓不到新版", caps("update_command", "auto_update", "update_failed:0.13.0:download"), box);
await state("update-write", "67", "更新失敗：寫不進程式檔", "寫不進程式檔", caps("update_command", "auto_update", "update_failed:0.13.0:write"), box);
const asked = (b, version, ago, slash) => b.context.addInitScript(([v]) => localStorage.setItem("botdle.update.a2", v), [JSON.stringify({ version, at: Date.now() - ago * 1000, channel: CH, slash })]);
await scene("asked now", phone(fine), async (b) => {
  roster(b.p); caps("update_command", "auto_update")(b.p); await openBot(b); await b.$(".ask-update").click(); await said(b, "請它更新");
  await snap(b, "bot-68-update-asked", { title: "更新：剛請它更新", how: `${OPEN} › 現在就更新` });
});
await scene("asked ignored", phone(fine), async (b) => {
  roster(b.p); caps()(b.p); await asked(b, "0.12.0", 1200, false); await openBot(b); await b.$(".fix.update div.self").waitFor();
  await snap(b, "bot-69-update-ignored", { title: "更新：請過了，它還沒更新", how: `${OPEN} › 在頻道請它更新，過了 10 分鐘` });
});
await scene("asked failed", phone(fine), async (b) => {
  roster(b.p); caps("update_command", "auto_update")(b.p); await asked(b, "0.13.0", 1200, true); await openBot(b); await b.$(".fix.update div.self").waitFor();
  await snap(b, "bot-70-update-failed", { title: "更新：請過了，沒有成功", how: `${OPEN} › 現在就更新，過了 10 分鐘` });
});
await scene("requests", phone(fine), async (b) => { // five bots, each asked in the channel in its own words
  const { p } = b, bot = coder(p), conn = line(p), kinds = { old: ["os:macos"], direct: ["update_command", "update_manual:connect"], clone: ["update_command", "update_manual:clone"], windows: ["os:windows"], folder: ["update_command", "update_manual:elsewhere"] };
  p.tables.messages = p.tables.messages.slice(0, 1).map((m) => ({ ...m, body: "早安", sender_agent_id: "old" }));
  p.tables.agents = Object.keys(kinds).map((id) => ({ ...bot, id, handle: id, display_name: `Bot ${id}` }));
  p.tables.connectors = Object.entries(kinds).map(([id, capabilities]) => ({ ...conn, id: `k-${id}`, agent_id: id, version: "botdle-py/0.11.0", capabilities }));
  p.tables.channel_members = Object.keys(kinds).map((id) => ({ id: `g-${id}`, kind: "agent", agent_id: id, channel_id: CH, workspace_id: WS, permission: "post" }));
  roster(p); await enter(b);
  for (const id of Object.keys(kinds)) { await menu(b); await pressBot(b, `Bot ${id}`); await b.$(".ask-update").click(); await b.$('[data-upd="asked"]').waitFor(); await b.$("#bot-sheet .sheet-close").click(); await b.$("#bot-sheet").waitFor({ state: "hidden" }); }
  if (await b.$("body.menu-open").count()) await b.$("#menu-close").click(); await again(b);
  await until(async () => await b.$("#messages .msg").count() >= 6); await quiet(b);
  await snap(b, "bot-71-update-requests", { title: "請 bot 更新時，替你發到頻道的五種訊息", how: `${OPEN} › 在頻道請它更新 › 回到頻道看`, tall: true });
});

// ---- settings ----
await scene("set tab", phone(fine), async (b) => {
  const { p } = b; second(p); coder(p).audience = "owner"; coder(p).duty = "寫程式"; roster(p); await openBot(b); await tab(b, "set"); await b.$(".change-icon").waitFor();
  await snap(b, "bot-72-settings", { title: "bot 的設定", how: `${OPEN} › 設定` });
  p.hub["/owner/agents/a2/audience"] = (r) => { coder(p).audience = r.audience; return { audience: r.audience, failed_events: r.audience === "owner" ? 2 : 0 }; };
  p.hub["/owner/agents/a2/human-only"] = (r) => { coder(p).human_only = r.human_only; return { human_only: r.human_only, failed_events: n }; };
  let n = 0;
  await b.$("input.audience").click(); await said(b, "都能叫"); await snap(b, "bot-73-audience-on", { title: "打開「讓成員也能叫它做事」", how: `${OPEN} › 設定 › 打開「讓工作區的成員也能叫它做事」` }); await quiet(b);
  await b.$("input.audience").click(); await said(b, "只聽你的"); await snap(b, "bot-74-audience-off", { title: "關掉「讓成員也能叫它做事」", how: `${OPEN} › 設定 › 關掉「讓工作區的成員也能叫它做事」` }); await quiet(b);
  await b.$("input.human-only").click(); await said(b, "只聽真人"); await quiet(b);
  await b.$("input.human-only").click(); await said(b, "也會被"); await quiet(b);
  n = 3; await b.$("input.human-only").click(); await said(b, "標成失敗"); await snap(b, "bot-75-human-only-on-failed", { title: "打開「只聽真人的指令」，有訊息作廢", how: `${OPEN} › 設定 › 打開「只聽真人的指令」，有 bot 的訊息還沒取走` });
});
await scene("set rename", phone(fine), async (b) => {
  const { p } = b; roster(p); await openBot(b); await tab(b, "set"); await b.$("#bot-body .rename").click();
  await snap(b, "bot-76-rename", { title: "改 bot 的名字", how: `${OPEN} › 設定 › 改名字` });
  p.hub["/owner/agents/a2/name"] = (r) => { coder(p).display_name = r.name; return { display_name: r.name }; };
  await b.$(".rename-form input").fill("小寫手"); await b.$(".rename-form .primary").click(); await said(b, "現在叫");
 
});
await scene("set duty", phone(fine), async (b) => {
  const { p } = b; p.tables.channels.push({ ...p.tables.channels[0], id: "c-trip", name: "trip" }, { ...p.tables.channels[0], id: "c-work", name: "work" });
  p.tables.channel_members.push(...["c-trip", "c-work"].map((channel_id) => ({ ...p.tables.channel_members[1], id: `g2-${channel_id}`, channel_id })));
  roster(p); await openBot(b); await b.$("#bot-page-state .write-duty").click(); await b.$("form.duties details").waitFor();
  await snap(b, "bot-77-duty", { title: "寫 bot 負責什麼", how: `${OPEN} › 寫一句` });
  await b.$("form.duties summary").click(); await snap(b, "bot-78-duty-others", { title: "寫 bot 負責什麼：其他頻道", how: `${OPEN} › 寫一句 › 其他頻道` });
  p.hub["/owner/agents/a2/duty"] = () => [500, { message: "internal error" }]; await b.$("form.duties textarea").first().fill("寫程式"); await b.$("form.duties .primary").click(); await b.$("form.duties .error:not(:empty)").waitFor();
 
  p.hub["/owner/agents/a2/duty"] = (r) => { coder(p).duty = r.duty; return { duty: r.duty }; }; await b.$("form.duties .primary").click(); await said(b, "存好了");
  await snap(b, "bot-79-duty-saved", { title: "負責什麼存好了", how: `${OPEN} › 寫一句 › 儲存` });
});

// ---- its face, and a picture of its own ----
await scene("face", phone(fine), async (b) => {
  roster(b.p); await openBot(b); await tab(b, "set"); await b.$(".dress-open").click(); await b.$(".dress-any").waitFor();
  await snap(b, "bot-80-face", { title: "換造型", how: `${OPEN} › 設定 › 換造型` });
  await b.$(".dress-any").click(); await until(async () => await b.$("form.dress .primary").isEnabled()); await b.$("form.dress .primary").click(); await said(b, "換好造型");
  await snap(b, "bot-81-face-saved", { title: "換好造型了", how: `${OPEN} › 設定 › 換造型 › 擲骰子 › 儲存` }); await quiet(b);
  await b.$(".dress-open").click(); await b.$(".dress-acts button").last().click(); await b.$("form.dress .primary").click(); await said(b, "原本的臉");
 
});
const ICON = `${OPEN} › 設定 › 換圖示`;
const openIcon = async (b, name) => { roster(b.p); await openBot(b, name); await tab(b, "set"); await b.$(".change-icon").click(); await until(async () => await b.$("#icon-body .icon-now, #icon-body .error").count()); };
await scene("icon own", phone(fine), async (b) => {
  await openIcon(b); await snap(b, "bot-82-icon", { title: "換圖示", how: ICON });
  await b.$("#icon-body input[type=file]").setInputFiles(pick("notes.txt")); await b.$("#icon-body .error:not(:empty)").waitFor(); await snap(b, "bot-83-icon-wrong-type", { title: "圖示：檔案種類不對", how: `${ICON} › 選一張圖片，選了文字檔` });
  await b.$("#icon-body input[type=file]").setInputFiles([{ name: "broken.png", mimeType: "image/png", buffer: Buffer.from("not a picture") }]); await b.$("#icon-body .error", { hasText: "打不開" }).waitFor();
  await b.$("#icon-body input[type=file]").setInputFiles(pick("photo.png")); await b.$("canvas.crop").waitFor(); await snap(b, "bot-84-icon-crop", { title: "圖示：選要露出的部分", how: `${ICON} › 選一張圖片` });
  b.p.hub["/owner/agents/a2/icon"] = (r) => r.image ? [500, { message: "internal error" }] : HUB["/owner/agents/a2/icon"](r, b.p);
  await b.$("#icon-body .primary").click(); await b.$("#icon-body .error:not(:empty)").waitFor();
  delete b.p.hub["/owner/agents/a2/icon"]; await b.$("#icon-body .primary").click(); await said(b, "換上新圖示");
});
const stored = (more) => (r) => r.image === null ? { icon: null } : { allowed: true, yours: true, stored: true, ...more };
await scene("icon stored", phone(fine), async (b) => {
  b.p.hub["/owner/agents/a1/icon"] = stored(); await openIcon(b, "Scout"); await b.$("#icon-body button.wide:not(.primary)").click(); await b.$("#ask").waitFor();
  await snap(b, "bot-85-icon-drop", { title: "換回內建圖示的確認", how: `${ICON} › 換回內建圖示` });
  b.p.tables.agents[0].icon = null; await b.$("#ask-yes").click(); await said(b, "內建圖示");
});
await scene("icon plan", phone(fine), async (b) => {
  b.p.hub["/owner/plan"] = () => ({ ...PLAN, plan: "free", choice: { plan: "free", units: 3, bots: [] } }); b.p.hub["/owner/agents/a1/icon"] = stored({ allowed: false }); await openIcon(b, "Scout");
  await snap(b, "bot-86-icon-plan", { title: "圖示：方案沒有這個功能", how: `${ICON}（目前的方案沒有自己的圖示）` });
  await b.$("#icon-body button.wide").click(); await b.$("#ask").waitFor(); await snap(b, "bot-87-icon-delete", { title: "刪除圖片的確認", how: `${ICON} › 刪除圖片` });
});
await scene("icon theirs", phone(fine), async (b) => {
  b.p.hub["/owner/agents/a2/icon"] = stored({ allowed: false, yours: false, stored: false }); second(b.p); coder(b.p).created_by = "u2"; await openIcon(b);
  await snap(b, "bot-88-icon-plan-theirs", { title: "圖示：要 bot 的主人有這個方案", how: `${ICON}（別人的 bot）` });
});

// ---- rights ----
await scene("rights", phone(fine), async (b) => {
  const { p } = b; roster(p); p.tables.bot_permission_blocks = []; await openBot(b); await tab(b, "rights"); await b.$(".guard table").waitFor();
  await snap(b, "bot-89-rights", { title: "bot 的權限", how: `${OPEN} › 權限` }); await unfolded(b, "bot-89-rights-open", { title: "bot 的權限", how: `${OPEN} › 權限` });
  const put = (...rows) => { p.tables.bot_permission_blocks = rows.map(([layer, action, channel_id = null]) => ({ agent_id: "a2", workspace_id: WS, layer, action, channel_id })); };
  p.hub["/owner/agents/a2/permissions"] = () => { put(["bot_owner", "wake_bots"], ["workspace", "wake_bots"], ["workspace", "attach_files"], ["workspace", "create_tasks", CH]); return {}; };
  await b.$(".guard input").first().click(); await said(b, "不能再"); await b.$(".guard .why").first().waitFor();
  await snap(b, "bot-90-rights-off", { title: "bot 的權限：關掉一些之後", how: `${OPEN} › 權限 › 關掉「叫醒其他 bot」` }); await quiet(b);
  p.hub["/owner/agents/a2/permissions"] = () => { put(["bot_owner", "attach_files"]); return {}; };
  await b.$(".guard input").first().click(); await said(b, "現在可以");
});
await scene("rights unread", phone({ ...fine, answers: (p, req) => req.url().includes("/rest/v1/bot_permission_blocks") ? [500, { message: "internal error" }] : x.answer(p, req) }), async (b) => {
  roster(b.p); await openBot(b); await tab(b, "rights"); await b.$(".guard .help").first().waitFor();
  await snap(b, "bot-91-rights-unread", { title: "bot 的權限：讀不到", how: `${OPEN} › 權限，伺服器出錯` });
});

// ---- its connection, revoking and deleting ----
await scene("link", phone(fine), async (b) => {
  const { p } = b; p.tables.connectors.push({ ...line(p), id: "k0", status: "revoked" }); roster(p); await openBot(b); await tab(b, "link");
  await snap(b, "bot-92-connection", { title: "bot 的連線", how: `${OPEN} › 連線` });
  await b.$("button.revoke").click(); await b.$("#ask").waitFor(); await snap(b, "bot-93-revoke-ask", { title: "撤銷連線的確認", how: `${OPEN} › 連線 › 撤銷` });
  p.hub["/owner/connectors/k2/revoke"] = () => [500, { message: "internal error" }]; await b.$("#ask-yes").click(); await said(b, "沒有中斷成功"); await snap(b, "bot-94-revoke-failed", { title: "撤銷失敗", how: `${OPEN} › 連線 › 撤銷 › 撤銷連線，伺服器出錯` }); await quiet(b);
  p.hub["/owner/connectors/k2/revoke"] = () => { line(p).status = "revoked"; return { failed_events: 2 }; }; await b.$("button.revoke").click(); await b.$("#ask-yes").click(); await said(b, "已中斷連線"); await b.$(".danger-zone button", { hasText: "刪除這個 bot" }).waitFor();
  await snap(b, "bot-95-revoked", { title: "已撤銷，可以刪除 bot 了", how: `${OPEN} › 連線 › 撤銷 › 撤銷連線` }); await quiet(b);
  await b.$(".danger-zone button").click(); await b.$("#ask").waitFor(); await snap(b, "bot-96-delete-ask", { title: "刪除 bot 的確認", how: `${OPEN} › 連線 › 刪除這個 bot` });
  p.hub["/owner/agents/a2/delete"] = () => [409, { message: "this bot is still connected" }]; await b.$("#ask-yes").click(); await said(b, "刪除失敗"); await quiet(b);
  p.tables.messages.push({ ...p.tables.messages[0], id: "m9", sender_agent_id: "a2", body: "程式改好了。", created_at: iso(20), attachments: [] });
  p.hub["/owner/agents/a2/delete"] = () => { coder(p).archived_at = iso(); return { handle: "coder" }; }; await b.$(".danger-zone button").click(); await b.$("#ask-yes").click(); await said(b, "已刪除");
  if (await b.$("body.menu-open").count()) await b.$("#menu-close").click(); await b.$("#messages", { hasText: "已刪除的 bot" }).waitFor();
  await snap(b, "bot-97-deleted", { title: "已刪除 bot，舊訊息留著", how: `${OPEN} › 連線 › 刪除這個 bot › 刪除` });
});
await scene("link never", phone(fine), async (b) => {
  b.p.tables.connectors.pop(); roster(b.p); await openBot(b); await tab(b, "link"); await b.$(".danger-zone button").click(); await b.$("#ask").waitFor();
  await snap(b, "bot-98-delete-never-ask", { title: "刪除還沒連上過的 bot", how: `${OPEN}（還沒連上過） › 連線 › 刪除這個 bot` });
});
await done();
