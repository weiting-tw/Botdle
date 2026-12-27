// The main channel screen and what is in it: first steps, side bar, bars, messages, the box to write in.
import { x, scene, snap, phone, done } from "./base.mjs";
const { U, zhHant, until } = x, T = zhHant.text, WS = "ws1", CH = "c-general", iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const NOISY = /Failed to load resource|Failed to fetch|realtime|WebSocket|net::ERR|no words for this error/;
const me = { sender_kind: "human", sender_agent_id: null, sender_user_id: U, hop: 0 }, OTHER = "u2";

// ---- the sample project, made small ----
const say = (p, id, ago, body, more = {}) => { const m = { id, workspace_id: WS, channel_id: CH, type: "text", hop: 1, sender_kind: "agent", sender_agent_id: "a1", sender_user_id: null, body, created_at: iso(ago), attachments: [], ...more }; p.tables.messages.push(m); return m; };
const bot = (p, id, handle, display_name, connection = {}, inside = true) => {
  p.tables.agents.push({ id, handle, display_name, icon: null, workspace_id: WS, human_only: false, created_at: iso(30000), created_by: U });
  if (connection) p.tables.connectors.push({ id: `k-${id}`, agent_id: id, workspace_id: WS, mode: "polling", status: "connected", self_status: "idle", capabilities: [], version: "botdle-py/0.12.0", paired_at: iso(20000), last_heartbeat_at: iso(3), last_poll_at: iso(3), observed_poll_interval_seconds: 10, ...connection });
  if (inside) p.tables.channel_members.push({ id: `g-${id}`, kind: "agent", agent_id: id, channel_id: CH, workspace_id: WS, permission: "post" });
};
const log = (p, message_id, agent, state, more = {}) => { const all = p.tables.message_state_log ??= []; all.push({ id: all.length + 1, message_id, channel_id: CH, connector_id: `k-${agent}`, state, reason_code: null, detail: { agent_id: agent }, at: iso(40), ...more }); };
const nobody = (p) => { for (const t of ["agents", "connectors", "channel_members", "messages"]) p.tables[t] = []; p.tables.message_state_log = []; };
const member = (p) => { // someone else's workspace
  p.hub["/owner/bootstrap"] = () => ({ workspace: { id: WS, name: "小安的工作區", owner_id: OTHER } });
  p.tables.workspace_members = [{ user_id: U, workspace_id: WS, role: "member", display_name: "阿明" }, { user_id: OTHER, workspace_id: WS, role: "owner", display_name: "小安" }];
};
const minutes = { observed_poll_interval_seconds: 3600, version: "routine/1", last_heartbeat_at: iso(600), last_poll_at: iso(600) };
const says = (b, sel, text) => b.$(sel).filter({ hasText: text }).first().waitFor();
const drawer = async ({ page, $ }) => { await $("#menu").click(); await page.waitForFunction(() => document.getElementById("sidebar").getBoundingClientRect().x === 0); };
const enter = async (b, there = "#messages :is(.msg, .notice-line)") => { await b.page.goto(x.home); await b.$(there).first().waitFor(); await b.page.waitForLoadState("networkidle"); };
const again = (b) => b.page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
const part = (key) => T[key].split(/\{\w+\}/).sort((a, b) => b.length - a.length)[0].replace(/\*\*|`/g, "").slice(0, 14);

// ---- first steps ----
const GUIDE = { guide: null, fine: NOISY };
const first = (n, name, title, how, set, act) => scene(`guide ${name}`, phone(GUIDE), async (b) => {
  nobody(b.p); set(b.p);
  await b.page.goto(x.home); await b.$("#guide button, #guide p").first().waitFor(); await b.page.waitForLoadState("networkidle");
  await act?.(b);
  await snap(b, `chat-${n}-guide-${name}`, { title, how, tall: true });
});
const echo = (p, how) => bot(p, "a1", "echo", "Echo", { capabilities: ["hosted"], ...how });
const unfold = async ({ $ }) => { if (await $("#guide .guide-fold").isVisible() && await $("#guide .guide-fold").getAttribute("aria-expanded") === "false") await $("#guide .guide-fold").click(); };
const send = async (b, text) => { await b.$("#body").fill(text); await b.$("#send-btn").click(); await b.$("#guide .guide-fold").waitFor(); await b.page.evaluate(() => document.activeElement.blur()); await unfold(b); };
const NEW = "第一次登入，開好自己的工作區";
await first("01", "hello", "新手引導第 1 步：跟內建的 bot 說話", NEW, echo, (b) => says(b, "#guide", part("guide.hello.ask")));
await first("02", "hello-written", "新手引導第 1 步：字已經填好", `${NEW} › 跟 @echo 打招呼`, echo, async (b) => { await b.$("#guide .primary").click(); await says(b, "#guide", part("guide.hello.written")); });
await first("03", "hello-sent", "新手引導第 1 步：等內建的 bot 回覆", "按 ↑ 送出打招呼的話，再點開訊息上方的「跟內建的 bot 說句話」", echo, async (b) => { await send(b, "@echo 你好"); await says(b, "#guide", part("guide.hello.sent")); });
await first("04", "hello-stuck", "新手引導第 1 步：內建的 bot 沒回應", `${NEW}，內建的 bot 剛好停了`, (p) => echo(p, { last_heartbeat_at: iso(9000), last_poll_at: iso(9000) }), (b) => says(b, "#guide", "現在沒有回應"));
await first("05", "add", "新手引導第 2 步：接上自己的 bot", "內建的 bot 回覆之後，點開訊息上方的「接上你自己的 bot」", (p) => { echo(p); say(p, "h1", 60, "@echo 你好", me); say(p, "h2", 50, "你說：你好", { reply_to_id: "h1" }); }, async (b) => { await unfold(b); await says(b, "#guide", "一直開著的電腦"); });
const connecting = (expires) => async (b) => {
  b.p.hub["/owner/connect"] = (q) => ({ agent: { handle: q.handle, display_name: q.display_name }, connect_code: "bdc_sample", expires_at: new Date(Date.now() + expires).toISOString() });
  await b.$("#guide .primary").click(); await b.$("#pick-code").click(); await b.$("#connect-name").fill("Helper"); await b.$("#connect-submit").click(); await b.$("#connect-copy-prompt").waitFor(); await b.page.keyboard.press("Escape");
};
await first("06", "add-waiting", "新手引導第 2 步：等 bot 連上", "新手引導 › 接上我的 bot › 取好名字、拿到連線碼後關掉視窗", () => {}, async (b) => { await connecting(1800000)(b); await says(b, "#guide", "它會先問你"); });
await first("07", "add-expired", "新手引導第 2 步：連線碼過期", "拿到連線碼後超過 30 分鐘沒有用", () => {}, async (b) => { await connecting(900)(b); await until(async () => { await again(b); return (await b.$("#guide").innerText()).includes("過期"); }); await says(b, "#guide", "過期"); });
await first("08", "add-left", "新手引導第 2 步：取好名字還沒連上", "上次取了名字就離開，再打開網頁", (p) => bot(p, "a2", "helper", "Helper", null), (b) => says(b, "#guide", part("guide.add.left")));
await first("09", "add-idle", "新手引導第 2 步：接上了但程式沒在跑", "bot 用了連線碼，但還沒啟動", (p) => bot(p, "a2", "helper", "Helper", { last_heartbeat_at: null, last_poll_at: null }), (b) => says(b, "#guide", part("guide.add.idle")));
await first("10", "ask", "新手引導第 3 步：叫 bot 做第一件事", "自己的 bot 連上之後", (p) => bot(p, "a2", "helper", "Helper"), (b) => says(b, "#guide", part("guide.ask.ask")));
await first("11", "ask-sent", "新手引導第 3 步：等 bot 回覆", "新手引導 › 請 @helper 介紹自己 › 按 ↑ 送出 › 點開訊息上方那一條", (p) => bot(p, "a2", "helper", "Helper"), async (b) => { await send(b, "@helper 請介紹你自己"); await says(b, "#guide", "60 秒"); });
await first("12", "ask-stuck", "新手引導第 3 步：bot 沒辦法回", "自己的 bot 接上了，之後電腦睡著了", (p) => bot(p, "a2", "helper", "Helper", { last_heartbeat_at: iso(9000), last_poll_at: iso(9000) }), (b) => says(b, "#guide", "沒辦法回你"));
const MCP = { capabilities: ["mcp"], last_heartbeat_at: iso(600), last_poll_at: iso(600) };
await first("13", "ask-mcp", "新手引導第 3 步：用 MCP 連的 bot", "用 MCP 接上 bot 之後", (p) => bot(p, "a2", "helper", "Helper", MCP), (b) => says(b, "#guide", "它用 MCP 連"));
await first("14", "ask-mcp-sent", "新手引導第 3 步：留話給用 MCP 連的 bot", "新手引導 › 請 @helper 介紹自己 › 按 ↑ 送出 › 點開訊息上方那一條", (p) => bot(p, "a2", "helper", "Helper", MCP), async (b) => { await send(b, "@helper 請介紹你自己"); await says(b, "#guide", "話留好了"); });
await first("15", "ask-slow", "新手引導第 3 步：隔一段時間才收訊息的 bot", "接上雲端排程的 bot 之後", (p) => bot(p, "a2", "helper", "Helper", minutes), (b) => says(b, "#guide", "隔一段時間才來"));
await first("16", "ask-slow-sent", "新手引導第 3 步：等隔一段時間才來的 bot", "新手引導 › 請 @helper 介紹自己 › 按 ↑ 送出 › 點開訊息上方那一條", (p) => bot(p, "a2", "helper", "Helper", minutes), async (b) => { await send(b, "@helper 請介紹你自己"); await says(b, "#guide", "下次來收訊息時"); });
await first("17", "done", "新手引導完成：bot 回覆了", "自己的 bot 第一次回覆的時候", (p) => bot(p, "a2", "helper", "Helper"), async (b) => {
  await send(b, "@helper 請介紹你自己"); await until(() => b.p.tables.messages.length);
  x.arrive(b.p, { ...say(b.p, "ans", 0, "你好，我是 Helper，可以幫你查資料和整理表格。", { sender_agent_id: "a2" }) }); b.p.tables.messages.pop();
  await says(b, "#toast", "完成！");
});
await scene("guide done-again", phone({ fine: NOISY }), async (b) => {
  nobody(b.p); bot(b.p, "a2", "helper", "Helper"); say(b.p, "h1", 60, "@helper 請介紹你自己", me); say(b.p, "h2", 50, "你好，我是 Helper。", { sender_agent_id: "a2", reply_to_id: "h1" });
  await enter(b); await drawer(b); await b.$("#set-open").click(); await b.$("#help-open").click(); await b.$("#guide-open").click(); await says(b, "#guide", part("guide.done.help"));
  await snap(b, "chat-18-guide-done-again", { title: "再看一次新手引導：已經完成", how: "點左上選單 › 設定 › 說明 › 新手引導" });
});
await first("19", "skipped", "跳過新手引導之後的提示", "新手引導 › 先跳過", echo, async (b) => { await b.$("#guide .link-btn", { hasText: "先跳過" }).click(); await says(b, "#toast", "好，之後想看"); });

// Someone who was invited.
const invited = (n, name, title, how, set, act) => first(n, `member-${name}`, title, how, (p) => { member(p); set(p); }, act);
const JOINED = "接受邀請，第一次進到別人的工作區";
await invited("20", "ask", "受邀的人第一次進來", JOINED, (p) => { bot(p, "a2", "helper", "Helper"); p.tables.agents[0].duty = "查資料、整理表格"; bot(p, "a3", "ada", "Ada", MCP); bot(p, "a4", "writer", "Writer", { last_heartbeat_at: iso(9000), last_poll_at: iso(9000) }); bot(p, "a5", "coder", "Coder"); bot(p, "a6", "planner", "Planner"); Object.assign(p.tables.agents[3], { audience: "owner", created_by: OTHER }); }, (b) => says(b, "#guide", "先跟"));
await invited("21", "slow", "受邀的人：bot 隔一段時間才來", `${JOINED}，那裡只有雲端排程的 bot`, (p) => bot(p, "a2", "helper", "Helper", minutes), (b) => says(b, "#guide", "它下次來"));
await invited("22", "asleep", "受邀的人：bot 現在都沒辦法回應", `${JOINED}，那裡的 bot 都沒在線上`, (p) => bot(p, "a2", "helper", "Helper", { last_heartbeat_at: iso(9000), last_poll_at: iso(9000) }), (b) => says(b, "#guide", part("guide.member.asleep")));
await invited("23", "owner-only", "受邀的人：bot 只聽擁有者", `${JOINED}，擁有者沒有開放 bot`, (p) => { bot(p, "a2", "helper", "Helper"); Object.assign(p.tables.agents[0], { audience: "owner", created_by: OTHER }); }, (b) => says(b, "#guide", part("guide.member.owner.only")));
await invited("24", "none", "受邀的人：頻道裡沒有 bot", `${JOINED}，頻道裡還沒有 bot`, () => {}, (b) => says(b, "#guide", part("guide.member.none")));
await invited("25", "paused", "受邀的人：頻道暫停了", `${JOINED}，頻道剛好暫停`, (p) => { bot(p, "a2", "helper", "Helper"); p.tables.channels[0].paused_at = iso(300); }, (b) => says(b, "#guide", part("guide.member.paused")));
await invited("26", "nochannel", "受邀的人：還沒有可以看的頻道", `${JOINED}，還沒被加進任何頻道`, (p) => { p.tables.channels = []; }, (b) => says(b, "#guide", "請工作區的管理員"));
await invited("27", "failed", "受邀的人：bot 這次沒辦法回", "跟 bot 打招呼，但它沒辦法回；點開訊息上方那一條", (p) => bot(p, "a2", "helper", "Helper"), async (b) => {
  await send(b, "@helper 你好"); const m = await until(() => b.p.tables.messages.at(-1)); log(b.p, m.id, "a2", "failed", { reason_code: "budget_exceeded" }); x.tell(b.p, "UPDATE", m.id); await until(async () => { await again(b); return (await b.$("#guide").innerText()).includes("這次沒辦法"); });
  await says(b, "#guide", "這次沒辦法回你");
});
await invited("28", "done", "受邀的人：bot 回覆了", "跟 bot 打招呼，等它回覆", (p) => bot(p, "a2", "helper", "Helper"), async (b) => {
  await send(b, "@helper 你好"); const m = await until(() => b.p.tables.messages.at(-1));
  x.arrive(b.p, { id: "ans", workspace_id: WS, channel_id: CH, type: "text", hop: 1, sender_kind: "agent", sender_agent_id: "a2", body: "你好！需要我幫你查什麼嗎？", created_at: iso(), attachments: [], reply_to_id: m.id });
  await says(b, "#toast", "回你了");
});
await invited("29", "locked", "受邀的人：第一個頻道是 🔒 頻道", `${JOINED}，進到 🔒 頻道`, (p) => { x.lockable(p); bot(p, "a2", "helper", "Helper"); p.tables.channels[0].e2e = true; }, (b) => says(b, "#guide", part("guide.member.locked")));

// ---- a channel with a few words in it ----
const home = (p) => {
  nobody(p); p.tables.workspace_members.push({ user_id: OTHER, workspace_id: WS, role: "member", display_name: "阿明" });
  bot(p, "a1", "scout", "Scout"); bot(p, "a2", "coder", "Coder");
  say(p, "m1", 500, "@scout 週末有什麼室內的展覽？", me); say(p, "m2", 480, "有兩個：\n- 科博館的恐龍展\n- 美術館的攝影展", { reply_to_id: "m1" });
};
const talk = (name, options, set, walk) => scene(name, phone({ fine: NOISY, ...options }), async (b) => { home(b.p); await set(b.p, b); await enter(b); await walk(b); });
const STALE = { last_heartbeat_at: iso(9000), last_poll_at: iso(9000) };

// ---- the side bar ----
await talk("side", {}, (p) => {
  p.tables.channels.push({ ...p.tables.channels[0], id: "c-trip", name: "trip" }, { ...p.tables.channels[0], id: "c-old", name: "budget", paused_at: iso(500) });
  p.rpc.task_list = []; p.rpc.waiting_on_me = [{ kind: "message", message_id: "m1", channel_id: CH, created_at: iso(720), at: iso(600), body: "@coder 比較三家旅館", files: [], bots: [{ agent_id: "a2", connector_id: "k-a2", state: "failed", reason: "human_only", sealed: null }] }];
}, async (b) => {
  await drawer(b); await b.$("#work-count").waitFor();
  await snap(b, "chat-30-side", { title: "側邊欄", how: "點左上選單" });
});
await talk("side states", {}, (p) => {
  bot(p, "b1", "writer", "Writer", STALE); bot(p, "b2", "ada", "Ada", MCP); bot(p, "b3", "daily", "Daily", minutes); bot(p, "b4", "weekly", "Weekly", { ...minutes, last_heartbeat_at: iso(90000), last_poll_at: iso(90000) });
  bot(p, "b5", "fresh", "Fresh", { last_heartbeat_at: null, last_poll_at: null }); bot(p, "b6", "nokey", "Nokey", { self_status: "model_auth_failed" }); bot(p, "b7", "busy", "Busy", { self_status: "busy" }); bot(p, "b8", "slow", "Slow", { last_heartbeat_at: iso(150), last_poll_at: iso(150) });
  bot(p, "b9", "gone", "Gone", { status: "revoked" }); bot(p, "c1", "newone", "Newone", null); bot(p, "c2", "stopped", "Stopped"); bot(p, "c3", "human", "Human");
  p.tables.agents.at(-2).plan_pause = "rate"; p.tables.agents.at(-1).human_only = true;
}, async (b) => {
  await drawer(b); await snap(b, "chat-32-side-bot-states", { title: "側邊欄：bot 的各種狀態", how: "點左上選單，看 Bot 清單", tall: true });
  await b.$("#bots-fold").click(); await says(b, "#sidebar", "有狀況");
  await snap(b, "chat-33-side-folded", { title: "側邊欄：收起 bot 清單，有 bot 出狀況", how: "點左上選單 › 點「Bot」把清單收起來" });
});
await scene("side empty", phone({ fine: NOISY }), async (b) => {
  nobody(b.p); b.p.tables.workspace_members[0].display_name = null; await enter(b, "#messages .empty");
  await snap(b, "chat-34-empty-first", { title: "空的頻道：還沒有任何 bot", how: "跳過新手引導，一個 bot 都還沒接" });
  await drawer(b); await snap(b, "chat-35-side-empty", { title: "側邊欄：還沒有 bot", how: "一個 bot 都還沒接，點左上選單" });
});

// ---- nothing in the channel ----
const empty = (n, name, title, how, set) => scene(`empty ${name}`, phone({ fine: NOISY }), async (b) => { nobody(b.p); set(b.p); await b.page.goto(x.home); const skip = b.$("#guide .link-btn"); await b.$("#guide .link-btn, #messages .empty").first().waitFor(); if (await skip.isVisible()) { await skip.click(); await b.$("#toast").waitFor({ state: "hidden" }); } await b.$("#messages .empty").waitFor(); await snap(b, `chat-${n}-empty-${name}`, { title, how }); });
await empty("37", "ready", "空的頻道：有 bot 可以叫", "打開一個還沒有訊息、已經有 bot 的頻道", (p) => bot(p, "a1", "scout", "Scout"));
await empty("38", "nobots", "空的頻道：bot 還沒加進來", "打開一個沒有 bot 的頻道（工作區裡已經有 bot）", (p) => bot(p, "a1", "scout", "Scout", {}, false));
await empty("39", "nochannel", "沒有可以看的頻道", "被邀請的人還沒被加進任何頻道", (p) => { member(p); p.tables.channels = []; });

// ---- the bars over the messages ----
await scene("bar live", phone({ fine: NOISY, realSocket: true }), async (b) => {
  home(b.p); await b.page.clock.install(); await enter(b); await b.page.clock.runFor(20000); await until(async () => { await b.page.clock.runFor(3000); return b.$("#live-note").isVisible(); }); await b.$("#live-note").waitFor();
  await b.page.clock.resume(); await snap(b, "chat-42-bar-live", { title: "提醒條：即時更新斷線", how: "即時連線斷了 8 秒以上" });
});
const FAILS = { answers: (p, req) => p.down && /\/rest\/v1\//.test(req.url()) ? [500, { message: "down" }] : x.answer(p, req) };
await talk("bar stale", FAILS, (p) => { p.tables.channels.push({ ...p.tables.channels[0], id: "c-trip", name: "trip" }); say(p, "t1", 60, "明天見", { channel_id: "c-trip" }); }, async (b) => {
  const go = async (name) => { await drawer(b); await b.$("#channels button", { hasText: name }).first().click(); };
  await go("trip"); await says(b, "#messages", "明天見"); b.p.down = true; await go("general"); await b.$("#stale-note").waitFor(); await b.page.waitForFunction(() => !document.body.classList.contains("menu-open")); await until(() => b.$("#toast").isHidden(), 9000);
  await snap(b, "chat-43-bar-stale", { title: "提醒條：讀不到最新內容", how: "網路或伺服器出問題時，切換到看過的頻道" });
});
await talk("unread", FAILS, (p) => { p.tables.channels.push({ ...p.tables.channels[0], id: "c-trip", name: "trip" }); }, async (b) => {
  b.p.down = true; await drawer(b); await b.$("#channels button", { hasText: "trip" }).first().click(); await says(b, "#messages .empty", part("unread.title"));
  await snap(b, "chat-44-unread", { title: "讀不到這個頻道的訊息", how: "網路或伺服器出問題時，切換到還沒看過的頻道" });
});
await talk("bar update", { app: true }, () => {}, async (b) => {
  const was = x.site.change;
  x.site.change = (path, body) => path === "index.html" ? String(body).replace(/(app\.js\?v=)\d+/, "$19002").replace("</head>", `<meta name="botdle-news" content="${encodeURIComponent("可以用名字或 @ 名字找 bot，封存的頻道也能還原。")}"></head>`) : body;
  try {
    await b.$("#body").fill("打到一半"); await again(b); await b.$("#update-note").waitFor();
    await snap(b, "chat-45-bar-update", { title: "提醒條：有新版本", how: "把 Botdle 裝在手機主畫面，有新版本時回到它" });
    await b.$("#attach-input").setInputFiles(x.pick("photo.png")); await b.$("#attach-list > *").first().waitFor(); await b.$("#update-now").click(); await says(b, "#toast", "還有沒送出");
    await snap(b, "chat-46-update-wait", { title: "還不能更新", how: "有檔案還沒送出時按「立即更新」" });
  } finally { x.site.change = was; }
});

// The server's filter by time, which the sample server leaves out: a jump to an old message reads by it.
const byTime = (p, req) => {
  const url = new URL(req.url()), q = url.searchParams, got = x.answer(p, req);
  if (url.pathname !== "/rest/v1/messages" || req.method() !== "GET" || !Array.isArray(got[1])) return got;
  let rows = got[1];
  for (const c of q.getAll("created_at")) { const [op, at] = [c.slice(0, c.indexOf(".")), new Date(c.slice(c.indexOf(".") + 1))]; rows = rows.filter((m) => ({ lte: new Date(m.created_at) <= at, gt: new Date(m.created_at) > at, gte: new Date(m.created_at) >= at })[op] ?? true); }
  if (q.get("limit")) rows = rows.slice(0, Number(q.get("limit")));
  return [got[0], rows, got[2]];
};
await talk("bar old", { answers: byTime }, (p) => {
  for (let i = 0; i < 130; i++) say(p, `n${i}`, 470 - i, i % 2 ? "好，我記下來了。" : "下一站要幾點到？", i % 2 ? {} : me);
  say(p, "last", 5, "你最早問的是這個", { reply_to_id: "m1" });
}, async (b) => {
  await b.$('[data-id="last"] .quote-fold').click(); await b.$('[data-id="last"] .quote-go').waitFor();
  await snap(b, "chat-47-quote", { title: "看被回覆的訊息", how: "點訊息上方被回覆的那一段" });
  await b.$('[data-id="last"] .quote-go').click(); await b.$("#old-note").waitFor();
  await snap(b, "chat-48-bar-old", { title: "提醒條：正在看較早的訊息", how: "點被回覆的那一段 › 跳到原訊息，原訊息在很前面" });
});
await talk("bar paused", {}, (p) => { p.tables.channels[0].paused_at = iso(300); }, async (b) => {
  await b.$("#paused-note").waitFor(); await b.$("#at-btn").waitFor(); await b.$("#body").fill("@scout 明天幾點出發？"); await b.$("#all-note").waitFor();
  await snap(b, "chat-50-paused", { title: "頻道已暫停，寫訊息給 bot", how: "打開已暫停的頻道，在輸入框 @ 一個 bot" });
  await b.$("#body").fill("@"); await b.$("#body").press("End"); await b.$("#mention-list").waitFor();
  await snap(b, "chat-51-paused-mention", { title: "頻道已暫停時的 @ 清單", how: "打開已暫停的頻道，在輸入框打 @" });
});
await talk("archived", {}, (p) => {
  const c = { ...p.tables.channels[0], archived_by: U, is_default: false };
  p.tables.channels.push({ ...c, id: "c-old", name: "summer-trip", archived_at: iso(86400 * 3) }, { ...c, id: "c-void", name: "draft", archived_at: iso(7200), archived_by: null });
  say(p, "o1", 86400 * 4, "行程都結束了，謝謝大家！", { channel_id: "c-old" });
}, async (b) => {
  const list = async () => { await drawer(b); await b.$("#set-open").click(); await b.$("#archived-open").click(); await says(b, "#settings-sheet, dialog[open]", "summer-trip"); };
  await list();
  await b.$("dialog[open] button", { hasText: "summer-trip" }).first().click(); await b.$("#archived-note").waitFor(); await says(b, "#messages", "行程都結束了");
  await snap(b, "chat-53-archived", { title: "看已封存的頻道", how: "設定 › 封存頻道 › 點頻道名稱" });
  await list(); await b.$("dialog[open] button", { hasText: "draft" }).first().click(); await says(b, "#messages", part("archived.empty"));
  await snap(b, "chat-54-archived-empty", { title: "已封存、沒有訊息的頻道", how: "設定 › 封存頻道 › 點一個沒有訊息的頻道" });
});

// ---- under a message: what became of it with each bot ----
const openLines = async (b) => { for (const s of ["#messages .chain details.all:not([open]) > summary", "#messages details.more:not([open]) > summary"]) for (let i = 0; i < 30 && await b.$(s).count(); i++) await b.$(s).first().click(); await b.page.evaluate(() => document.activeElement.blur()); };
const reasons = (n, title, all) => talk(`why ${n}`, {}, (p) => {
  p.tables.messages = []; p.tables.workspace_members[1].display_name = "阿明";
  all.forEach(([code, more = {}], i) => { const id = `w${i}`, handle = ["ada", "writer", "daily", "helper", "planner", "mia", "leo", "nova", "otto"][i]; bot(p, id, handle, handle, {}, code !== "not_in_channel" || more.inside); log(p, "ask", id, "dispatched", { at: iso(59) }); log(p, "ask", id, more.state ?? "failed", { reason_code: code, detail: { agent_id: id, ...more.detail } }); Object.assign(p.tables.agents.at(-1), more.bot); });
  say(p, "ask", 60, "@all 請把進度回報一下", me);
}, async (b) => { await b.$("#messages .chain").first().waitFor(); await openLines(b); await snap(b, `chat-${n}`, { title, how: "bot 沒有回覆時，點開訊息下面的紅字", tall: true }); });
await reasons("60-why-connection", "為什麼沒回覆（1）：bot 沒連上", [["revoked"], ["agent_not_running"], ["connector_offline"], ["retry_exhausted"], ["model_auth_failed"], ["session_busy_timeout"], ["session_reset"], ["processing_timeout", { state: "timeout" }], ["other"]]);
await reasons("61-why-rules", "為什麼沒回覆（2）：頻道或權限擋住", [["not_in_channel"], ["hop_limit"], ["human_only"], ["bot_audience", { bot: { created_by: OTHER, audience: "owner" } }], ["bot_audience", { bot: { audience: "owner" } }], ["bot_permission"], ["permission_denied"], ["budget_exceeded"], ["plan_paused"]]);
await reasons("62-why-more", "為什麼沒回覆（3）：頻道、任務和 🔒", [["channel_paused"], ["channel_archived"], ["not_in_channel", { inside: true }], ["task_overdue", { state: "timeout" }], ["reassigned"], ["reassigned", { detail: { to_agent_id: "w5" } }], ["other", { detail: { e2e: "no_keys" } }], ["other", { detail: { e2e: "too_old" } }], ["other", { detail: { e2e: "bad" } }]]);
await talk("why waiting", {}, (p) => {
  p.tables.messages = [];
  const w = [["writer", STALE], ["fresh", { last_heartbeat_at: null, last_poll_at: null }], ["weekly", { ...minutes, last_heartbeat_at: iso(90000), last_poll_at: iso(90000) }], ["echo", { ...STALE, capabilities: ["hosted"] }], ["nokey", { self_status: "model_auth_failed" }], ["ada", MCP], ["daily", minutes], ["night", { ...minutes, observed_poll_interval_seconds: null }], ["quick", {}], ["plain", { observed_poll_interval_seconds: null }]];
  w.forEach(([h, how], i) => { bot(p, `w${i}`, h, h, how); log(p, "ask", `w${i}`, "dispatched"); });
  log(p, "ask", "w8", "dispatched", { reason_code: "lease_expired" });
  say(p, "ask", 60, "@all 請把進度回報一下", me);
}, async (b) => {
  await b.$("#messages .chain").first().waitFor(); await openLines(b);
  await snap(b, "chat-63-waiting", { title: "還在等 bot 收到訊息", how: "送出訊息後，點開訊息下面每個 bot 的狀態", tall: true });
});
await talk("why left", {}, (p) => {
  p.tables.messages = [];
  bot(p, "w1", "writer", "Writer", STALE); bot(p, "w2", "paused", "Paused"); p.tables.agents.at(-1).plan_pause = "quota"; bot(p, "w3", "away", "Away", {}, false); bot(p, "w4", "gone", "Gone", { status: "revoked" }); bot(p, "w5", "nokey", "Nokey", { self_status: "model_auth_failed" });
  for (const w of ["w1", "w2", "w3", "w4", "w5"]) log(p, "ask", w, "accepted");
  say(p, "ask", 60, "@all 請把進度回報一下", me);
}, async (b) => {
  await b.$("#messages .chain").first().waitFor(); await openLines(b);
  await snap(b, "chat-64-left", { title: "bot 收到了，後來沒有回應", how: "bot 收到訊息後斷線；點開訊息下面的狀態", tall: true });
});
await talk("why member", {}, (p) => { member(p); p.tables.messages = []; bot(p, "w1", "ada", "Ada", {}, false); log(p, "ask", "w1", "failed", { reason_code: "not_in_channel" }); say(p, "ask", 60, "@ada 請把進度回報一下", me); }, async (b) => {
  await b.$("#messages .chain").first().waitFor(); await openLines(b); if (await b.$("#guide .icon-btn").isVisible()) { await b.$("#guide .guide-head .icon-btn").click(); await b.$("#toast").waitFor({ state: "hidden" }); }
  await snap(b, "chat-68-why-member", { title: "bot 不在這個頻道（一般成員看到的）", how: "一般成員 @ 一個不在頻道裡的 bot，點開訊息下面的紅字" });
});
await talk("seen", {}, (p) => {
  for (const [id, h] of [["w1", "ada"], ["w2", "writer"], ["w3", "daily"], ["w4", "nova"], ["w5", "leo"], ["w6", "mia"], ["w7", "otto"]]) bot(p, id, h, h[0].toUpperCase() + h.slice(1));
  say(p, "ask", 100, "@all 誰有空幫忙整理照片？", me);
  log(p, "ask", "a1", "processing"); log(p, "ask", "a2", "replied", { detail: { agent_id: "a2", no_reply: true, reaction: "👀" } }); log(p, "ask", "w1", "replied", { detail: { agent_id: "w1", no_reply: true } }); log(p, "ask", "w2", "replied", { detail: { agent_id: "w2", no_reply: true, reaction: "👍" } });
  p.tables.message_reactions.push({ message_id: "ask", channel_id: CH, emoji: "👍", agent_id: "w2", user_id: null, created_at: iso(39) }, { message_id: "ask", channel_id: CH, emoji: "🎉", agent_id: null, user_id: OTHER, created_at: iso(38) });
  for (const [w, status] of [["w3", "pending"], ["w4", "rejected"], ["w5", "expired"]]) { log(p, "ask", w, "replied", { detail: { agent_id: w, no_reply: true } }); say(p, `q-${w}`, 30, "要買雲端空間", { type: "approval_request", sender_agent_id: w, reply_to_id: "ask" }); p.tables.approvals.push({ id: `ap-${w}`, request_message_id: `q-${w}`, action_summary: "買雲端空間", payload: {}, status, decided_by: status === "rejected" ? U : null, decided_at: status === "rejected" ? iso(10) : null, note: null, expires_at: iso(status === "expired" ? 5 : -3600), approver_ids: [U] }); }
  log(p, "ask", "w6", "replied", { at: iso(20) }); log(p, "ask", "w7", "replied", { detail: { agent_id: "w7", no_reply: true, task_done: true } });
}, async (b) => {
  await b.$('[data-id="ask"] .eyes-open').click(); await b.$("#eyes-ask").waitFor(); await openLines(b);
  await snap(b, "chat-65-seen", { title: "誰看過、誰在處理、誰在等核准", how: "點訊息下面 👀 旁邊的箭頭，再點開每個 bot 的狀態", tall: true });
});
const working = (n, name, title, bots) => talk(`typing ${name}`, {}, (p) => { say(p, "ask", 20, "@all 請把進度回報一下", me); bots.forEach((h, i) => { bot(p, `w${i}`, h.toLowerCase(), h); log(p, "ask", `w${i}`, "processing", { at: iso(5) }); }); }, async (b) => { await b.$("#messages .typing").waitFor(); await snap(b, `chat-${n}-typing-${name}`, { title, how: "bot 收到訊息、還沒回覆的時候，看最下面" }); });
await working("66", "one", "一個 bot 正在處理", ["Ada"]);
await working("67", "many", "好幾個 bot 正在處理", ["Ada", "Writer", "Daily", "Nova", "Leo"]);

// ---- kinds of messages ----
const LONG = `三天兩夜的行程排好了。\n\n${"這一段說明每一站的時間、交通和要先訂的東西。".repeat(18)}\n\n細節都在上面。`;
await talk("point", {}, (p) => { p.tables.messages = []; for (const [i, id] of ["p1", "p2", "p3", "p4", "p5"].entries()) say(p, id, 100 - i, LONG); p.hub = { ...p.hub, "/owner/summary": () => ({ enabled: true }), "/owner/messages/p2/summary": () => ({ summary: "行程排好了，星期五前要決定訂哪一家。" }), "/owner/messages/p3/summary": () => [502, { message: "summary_refused: no" }], "/owner/messages/p4/summary": () => [429, { message: "summary_person_limit: today" }] }; }, async (b) => {
  await b.page.route("**/owner/messages/p5/summary", () => {});
  await b.$("#messages .point button").first().waitFor();
  for (const [id, state] of [["p2", "done"], ["p3", "failed"], ["p4", "used"], ["p5", "busy"]]) { await b.$(`[data-id="${id}"] .point button`).click(); await b.$(`[data-id="${id}"] .point.${state}`).waitFor(); }
  await snap(b, "chat-70-point", { title: "長訊息的「看重點」：還沒按、整理好、沒成功、今天用完、正在整理", how: "收到很長的訊息時，點「看重點」", tall: true });
});
await talk("fold", {}, (p) => { p.tables.messages = []; say(p, "p1", 100, LONG.replace(/(這一段.*?。)\1+/, (all) => all.slice(0, 220)), { hop: 3 }); }, async (b) => {
  await b.$("#messages .fold-btn").click(); await says(b, "#messages .fold-btn", "收合"); await snap(b, "chat-78-unfolded", { title: "展開的長訊息，也是 bot 之間第 3 輪的回覆", how: "點長訊息的「展開全文」", tall: true });
});
const ask = (p, id, ago, summary, how, by = "a1") => { say(p, id, ago, "旅行社說今天訂有早鳥價。", { type: "approval_request", sender_agent_id: by }); if (how) p.tables.approvals.push({ id: `ap-${id}`, request_message_id: id, action_summary: summary, payload: { 金額: 1200, 張數: 2 }, status: "pending", decided_by: null, decided_at: null, note: null, expires_at: iso(-3600), approver_ids: [U], ...how }); };
await talk("approval", { answers: (p, req) => /decide$/.test(req.url()) && p.down ? [500, { message: "down" }] : x.answer(p, req) }, (p) => {
  p.tables.messages = []; ask(p, "q1", 50, "訂兩張科博館的票", {});
  p.hub["/owner/approvals/ap-q1/decide"] = ({ decision, note }) => { Object.assign(p.tables.approvals[0], { status: decision, note, decided_by: U, decided_at: iso() }); x.arrive(p, { ...p.tables.messages[0], ...me, id: "said", type: "status", reply_to_id: "q1", body: `已核准\n${note}`, meta: { event: "approval_decided", status: decision }, created_at: iso() }); return { status: decision }; };
}, async (b) => {
  const card = b.$('[data-id="q1"] .card'); await card.locator("summary").click();
  await snap(b, "chat-71-approval", { title: "核准請求：等你決定", how: "bot 要做需要同意的事；點開「詳細資料」" });
  b.p.down = true; await card.locator("textarea").fill("在預算內"); await card.getByRole("button", { name: "核准", exact: true }).click(); await says(b, "#toast", "沒有完成");
  await snap(b, "chat-72-approval-failed", { title: "核准沒有成功", how: "按「核准」時伺服器出問題" });
  b.p.down = false; await card.getByRole("button", { name: "核准", exact: true }).click(); await says(b, "#messages", "核准了這個請求"); await says(b, "#toast", "已核准");
  await snap(b, "chat-73-approval-done", { title: "核准之後", how: "在核准請求按「核准」" });
});
await talk("approval states", {}, (p) => {
  p.tables.messages = []; const at = { decided_by: U, decided_at: iso(60) };
  ask(p, "q1", 90, "訂兩張科博館的票", { status: "approved", ...at, note: "在預算內" }); ask(p, "q2", 80, "訂五星級旅館", { status: "rejected", ...at, note: "太貴了" });
  ask(p, "q3", 70, "租一台九人座", { expires_at: iso(20) }); ask(p, "q4", 60, "買旅行保險", { status: "cancelled" }); ask(p, "q5", 50, "", null);
}, async (b) => { await snap(b, "chat-74-approval-states", { title: "核准請求的結果：已核准、已拒絕、已過期、已取消、狀態不明", how: "往回看以前的核准請求", tall: true }); });
await talk("approval wait", {}, (p) => { member(p); p.tables.messages = []; ask(p, "q1", 90, "訂兩張科博館的票", { approver_ids: [] }); ask(p, "q2", 80, "租一台九人座", { approver_ids: [OTHER] }); }, async (b) => {
  await says(b, "#messages", part("approval.wait.named")); await b.$("#guide .guide-head .icon-btn").click(); await b.$("#toast").waitFor({ state: "hidden" }); await snap(b, "chat-75-approval-wait", { title: "核准請求：等別人決定", how: "一般成員看到 bot 的核准請求", tall: true });
});
await talk("task cards", {}, (p) => {
  p.tables.messages = []; bot(p, "w1", "ada", "Ada"); bot(p, "w2", "writer", "Writer"); bot(p, "w3", "nova", "Nova"); bot(p, "w4", "leo", "Leo"); bot(p, "w5", "mia", "Mia"); bot(p, "w6", "otto", "Otto"); bot(p, "w7", "daily", "Daily"); bot(p, "w8", "helper", "Helper");
  const all = ["a2", "w1", "w2", "w3", "w4", "w5", "w6", "w7", "w8"], T1 = { type: "task_request", task: { goal: "排好三天兩夜的行程", done_when: "每一站都有時間和交通" } };
  say(p, "t1", 90, "大家分頭查，今天要交。", { ...T1, mentioned_agent_ids: all });
  const task = (agent_id, state, more = {}) => ({ id: `as-${agent_id}`, message_id: "t1", channel_id: CH, agent_id, state, reassigned_to: null, result_message_id: null, ...more });
  p.tables.task_assignments = [task("a2", "done", { result_message_id: "r1" }), task("w1", "open"), task("w2", "timeout"), task("w3", "plan_paused"), task("w4", "reassigned", { reassigned_to: "as-w1" }), task("w5", "reassigned"), task("w6", "done"), task("w7", "open"), task("w8", "open")];
  log(p, "t1", "w1", "processing"); log(p, "t1", "w2", "timeout", { reason_code: "task_overdue" }); log(p, "t1", "w6", "replied", { detail: { agent_id: "w6", task_done: true, no_reply: true } }); log(p, "t1", "w7", "failed", { reason_code: "other" }); log(p, "t1", "w8", "timeout", { reason_code: "processing_timeout" });
  say(p, "r1", 50, "行程排好了，共六站。", { type: "task_result", sender_agent_id: "a2", reply_to_id: "t1" }); say(p, "r2", 45, "我也排了一份。", { type: "task_result", sender_agent_id: "w5", reply_to_id: "t1" }); say(p, "r3", 40, "上週的照片整理好了。", { type: "task_result", sender_agent_id: "a2", reply_to_id: "far-away" });
  say(p, "t2", 30, "有空的人幫忙找餐廳", { type: "task_request", mentioned_agent_ids: [] });
}, async (b) => { await b.$("#messages .card").first().waitFor(); await snap(b, "chat-76-task-cards", { title: "任務請求和任務結果的卡片", how: "bot 之間交代工作時，頻道裡會出現", tall: true }); });
await talk("notices", {}, (p) => {
  const n = (id, event, meta = {}) => say(p, id, 100 - Number(id.slice(1)), "", { sender_kind: "system", sender_agent_id: null, meta: { event, agent_id: "a1", handle: "scout", display_name: "Scout", ...meta } });
  n("n1", "bot_joined"); n("n2", "bot_reconnected"); n("n3", "bot_left"); n("n4", "bot_rate_paused"); n("n5", "bot_quota_reached"); n("n6", "plan_choose_bots", { until: iso(-86400 * 6), kept: "@scout" }); n("n7", "plan_bots_kept", { kept: "@scout" });
}, async (b) => { await b.$("#messages .notice-line").nth(6).waitFor(); await snap(b, "chat-77-notices", { title: "頻道裡的通知", how: "bot 加入、離開、被暫停，或方案改變時", tall: true }); });

// ---- what to do with a message ----
await talk("message", { answers: (p, req) => p.down && req.url().includes("message_reactions") && req.method() !== "GET" ? [500, { message: "down" }] : x.answer(p, req) }, (p) => { say(p, "m3", 30, "那就這樣決定", { reply_to_id: "deleted" }); }, async (b) => {
  const row = b.$('[data-id="m2"]');
  await row.locator(".react-btn").click(); await b.$("#emoji-pick").waitFor();
  await snap(b, "chat-80-emoji", { title: "在訊息上按 emoji", how: "點訊息下面的笑臉（下方那則回覆的原訊息已經刪除）" });
  b.p.down = true; await b.$("#emoji-pick button").first().click(); await says(b, "#toast", "emoji 沒有按成功"); b.p.down = false;
  await snap(b, "chat-81-emoji-failed", { title: "emoji 沒有按成功", how: "按 emoji 時伺服器出問題" }); await b.$("#toast").waitFor({ state: "hidden" });
  await row.locator(".more-btn").click(); await b.$("#msg-menu").waitFor();
  await snap(b, "chat-82-message-menu", { title: "一則訊息的選單", how: "點訊息下面的 ⋯" }); await b.page.keyboard.press("Escape");
  await row.locator(".reply-btn").click(); await b.$("#reply-to").waitFor();
  await snap(b, "chat-83-reply", { title: "正在回覆一則訊息", how: "點訊息下面的回覆箭頭" });
});

// ---- sending ----
await talk("send", { answers: (p, req) => p.down && req.method() === "POST" && /\/rest\/v1\/messages/.test(req.url()) ? [500, { message: "down" }] : x.answer(p, req) }, (p) => { p.tables.channels.push({ ...p.tables.channels[0], id: "c-trip", name: "trip" }); }, async (b) => {
  const { page, $ } = b; let let_go; const held = new Promise((r) => { let_go = r; });
  await page.route("**/owner/attachments", async (route) => { await held; await route.fallback(); });
  await $("#attach-input").setInputFiles(x.pick("photo.png", "paper.pdf")); await $("#attach-list > *").nth(1).waitFor(); await $("#body").fill("這是上次的照片"); await $("#send-btn").click(); await says(b, "#messages", "上傳 1/2");
  await snap(b, "chat-84-uploading", { title: "正在上傳檔案", how: "附上檔案再按 ↑ 送出" });
  b.p.down = true; let_go(); await $("#messages .out-failed").waitFor(); await says(b, "#toast", "沒送出");
  await snap(b, "chat-85-send-failed", { title: "訊息沒送出", how: "送出時伺服器出問題" });
});
await talk("send sending", {}, () => {}, async (b) => {
  await b.page.route("**/rest/v1/messages*", (route) => route.request().method() === "POST" ? undefined : route.fallback());
  await b.$("#body").fill("明天早上九點集合"); await b.$("#send-btn").click(); await says(b, "#messages", "傳送中");
  await snap(b, "chat-86-sending", { title: "訊息傳送中", how: "按 ↑ 送出，網路比較慢的時候" });
});
await talk("send elsewhere", {}, (p) => { p.tables.channels.push({ ...p.tables.channels[0], id: "c-trip", name: "trip" }); say(p, "t1", 60, "明天見", { channel_id: "c-trip" }); }, async (b) => {
  let let_go; const held = new Promise((r) => { let_go = r; });
  await b.page.route("**/rest/v1/messages*", async (route) => { if (route.request().method() !== "POST") return route.fallback(); await held; await route.fulfill({ status: 500, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: '{"message":"down"}' }); });
  await b.$("#body").fill("明天早上九點集合"); await b.$("#send-btn").click(); await says(b, "#messages", "傳送中");
  await drawer(b); await b.$("#channels button", { hasText: "trip" }).first().click(); await says(b, "#messages", "明天見"); await b.page.waitForFunction(() => document.getElementById("sidebar").getBoundingClientRect().right <= 0); let_go(); await says(b, "#toast", "的訊息沒有送出");
  await snap(b, "chat-87-send-failed-there", { title: "另一個頻道的訊息沒送出", how: "送出後馬上換到別的頻道，之後才失敗" });
});
await talk("send unsure", {}, () => {}, async (b) => {
  let back = false;
  await b.page.route("**/rest/v1/messages*", (route) => { const q = route.request(); return q.method() === "POST" ? route.abort() : !q.url().includes("idempotency_key=eq") ? route.fallback() : !back ? route.abort() : route.fulfill({ contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify([{ idempotency_key: /idempotency_key=eq\.([^&]+)/.exec(q.url())[1] }]) }); });
  await b.$("#body").fill("明天早上九點集合"); await b.$("#send-btn").click(); await b.$("#messages .out-failed").waitFor(); await b.$("#toast").waitFor({ state: "hidden" });
  await b.$("#messages .out-failed .link-btn").click(); await says(b, "#toast", "還不能放回輸入框");
  await snap(b, "chat-88-send-unsure", { title: "還不知道有沒有送到", how: "斷線時送出失敗，再按「放回輸入框」" });
  back = true; await b.$("#messages .out-failed .link-btn").click(); await says(b, "#toast", "其實已經送到了"); await snap(b, "chat-89-send-arrived", { title: "其實已經送到了", how: "連線恢復後，再按一次「放回輸入框」" });
});

// ---- the box to write in ----
const crowd = (p) => { p.tables.workspace_members.push(...["小美", "小美"].map((display_name, i) => ({ user_id: `p${i}`, workspace_id: WS, role: i ? "admin" : "member", display_name, created_at: `2026-0${3 + i}-04T04:00:00Z` }))); for (const user_id of ["p0"]) p.tables.channel_members.push({ id: `g-${user_id}`, kind: "human", user_id, agent_id: null, channel_id: CH, workspace_id: WS, permission: "post" }); };
await talk("mention", {}, (p) => { crowd(p); bot(p, "w1", "ada", "Ada", MCP); bot(p, "w2", "writer", "Writer", STALE); p.tables.agents.at(-1).human_only = true; }, async (b) => {
  await b.$("#at-btn").click(); await b.$("#mention-list").waitFor();
  await snap(b, "chat-90-mention", { title: "選要 @ 的 bot 或人", how: "點輸入框左邊的 @" });
  await b.$("#mention-list").evaluate((n) => { n.scrollTop = n.scrollHeight; }); await snap(b, "chat-95-mention-people", { title: "@ 清單往下捲：同名的人", how: "點輸入框左邊的 @ › 往下捲" });
  await b.$('#mention-list [data-id="person:p0"]').click(); await says(b, "#all-note", "會通知"); await snap(b, "chat-91-mention-person", { title: "@ 一個人時的說明", how: "點輸入框左邊的 @ › 選一個人" });
  await b.$("#body").fill("@all 誰有空？"); await says(b, "#all-note", "@all 會叫醒"); await snap(b, "chat-92-mention-all", { title: "@all 的說明", how: "在輸入框打 @all" });
});
await talk("mention nobody", {}, (p) => { for (const a of p.tables.agents) a.human_only = true; }, async (b) => {
  await b.$("#body").fill("@all 誰有空？"); await says(b, "#all-note", part("all.nobody")); await snap(b, "chat-93-mention-nobody", { title: "@all 叫不醒任何 bot", how: "頻道裡的 bot 都只聽真人點名，在輸入框打 @all" });
});
await talk("mention toomany", {}, (p) => { const names = ["小美", "Ben", "阿德", "小玲", "Amy", "老王", "小林", "Tom", "阿珍", "小胖", "Eva", "阿龍"]; names.forEach((display_name, i) => { p.tables.workspace_members.push({ user_id: `p${i}`, workspace_id: WS, role: "admin", display_name }); }); }, async (b) => {
  for (const [i, name] of ["小美", "Ben", "阿德", "小玲", "Amy", "老王", "小林", "Tom", "阿珍", "小胖", "Eva"].entries()) { await b.$("#at-btn").click(); await b.$(`#mention-list [data-id="person:p${i}"]`).click(); }
  await says(b, "#all-note", "最多通知"); await snap(b, "chat-94-mention-toomany", { title: "@ 太多人", how: "在同一則訊息 @ 超過 10 個人" });
});
const keeps = (p, req) => { if (req.method() === "PATCH" && req.url().includes("/rest/v1/channels")) Object.assign(p.tables.channels[0], req.postDataJSON()); return x.answer(p, req); };
await talk("hops", { answers: keeps }, () => {}, async (b) => {
  await b.$("#channel-gear").click(); await b.$("#channel-sheet").waitFor(); const open = () => b.$("#channel-hops").evaluate((n) => { for (let d = n; d = d.parentElement?.closest("details");) d.open = true; }); await open();
  await b.$("#channel-hops").fill("50"); await b.$("#channel-hops").press("Enter"); await b.$("#channel-hops").blur(); await says(b, "#toast", "1 到 20"); await snap(b, "chat-96-hops-range", { title: "來回輪數超過範圍", how: "點右上的頻道設定 › bot 之間最多來回幾輪 › 填 50" });
  await b.$("#toast").waitFor({ state: "hidden" }); await open(); await b.$("#channel-hops").fill("6"); await b.$("#channel-hops").blur(); await says(b, "#toast", "來回上限改成"); await snap(b, "chat-97-hops-saved", { title: "來回輪數存好了", how: "點右上的頻道設定 › bot 之間最多來回幾輪 › 改數字" });
});
await done();
