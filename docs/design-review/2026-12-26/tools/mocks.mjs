// 兩個方向的示意圖：先寫出可以直接打開的 HTML，再截圖。
//   node docs/design-review/2026-12-26/tools/mocks.mjs [只拍這個名字開頭的]
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { drawing, looks } from "../../../../web/faces.js";

const dir = fileURLToPath(new URL("../proposals/", import.meta.url)), only = process.argv[2] ?? "";
const BOTS = { coder: ["Coder", 1, "busy"], echo: ["Echo", 7, "ok"], helpdesk: ["小幫手", 5, "ok"], ledger: ["阿帳", 4, "ok"], nightly: ["夜班", 6, "asleep"], scout: ["Scout", 0, "ok"], writer: ["Writer", 3, "ok"] };
const face = (h, dot = true) => { const [, c, st] = BOTS[h]; return `<span class="face drawn f${c}${st === "ok" ? "" : ` ${st}`}" aria-hidden="true"><svg viewBox="0 0 100 100">${drawing(looks(h, "2026-12-26T00:00:00Z"))}</svg>${!dot ? "" : st === "asleep" ? `<span class="zzz"><span></span><span></span><span></span></span>` : `<span class="dot ${st === "busy" ? "warn" : "ok"}">${st === "busy" ? "<span></span>".repeat(3) : ""}</span>`}</span>`; };
const logo = `<span class="face f1" aria-hidden="true"><i></i><i></i></span>`, i = (n) => `<span class="i i-${n}" aria-hidden="true"></span>`;
const icon = (n, label, more = "") => `<button class="icon-btn${more === "data-phone" ? " phone" : ""}" aria-label="${label}" title="${label}" ${more}>${i(n)}</button>`;
const go = (to) => `data-go="${to}"`;
const row = (name, val = "", { more = "", sub = "", next = true, lead = "", cls = "" } = {}) => `<button ${more} class="${cls}">${lead}<span class="two"><b>${name}</b>${sub ? `<small>${sub}</small>` : ""}</span>${val ? `<span class="val">${val}</span>` : `<span class="val"></span>`}${next ? i("next") : ""}</button>`;
const tog = (on, label) => `<button class="tog${on ? " on" : ""}" role="switch" aria-checked="${on}" aria-label="${label}" data-tog></button>`;

const page = (title, cls, body) => `<!doctype html>
<html lang="zh-Hant" data-theme="blue">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<script>document.documentElement.dataset.mode = /dark/.test(location.search) || (!/light/.test(location.search) && matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light";</script>
<link rel="stylesheet" href="base.css"><link rel="stylesheet" href="mock.css">
</head>
<body class="${cls}">
${body}
<script>
// 示意圖：只有換頁、分頁和開關會動，不會存任何東西
for (const d of document.querySelectorAll("dialog[data-modal]")) { d.showModal(); document.activeElement.blur(); }
addEventListener("click", (e) => {
  const b = e.target.closest("button, [data-shut]"); if (!b) return;
  if (b.dataset.go) location.href = b.dataset.go.replace(/(\\.html)/, "$1" + location.search);
  if ("shut" in b.dataset) document.body.classList.remove("menu-open");
  if ("open" in b.dataset) document.body.classList.add("menu-open");
  if ("tog" in b.dataset) b.setAttribute("aria-checked", b.classList.toggle("on"));
  if (b.role === "tab") pick(b.dataset.tab);
});
function pick(n) { for (const t of document.querySelectorAll("[role=tab]")) t.setAttribute("aria-selected", t.dataset.tab === (n === "duty" ? "set" : n)); for (const p of document.querySelectorAll("[data-pane]")) p.hidden = p.dataset.pane !== n; }
if (location.hash === "#end") { const b = document.querySelector(".sheet-body"); b.scrollTop = b.scrollHeight; }
if (document.querySelector("[role=tab]")) pick(location.hash.slice(1) || document.querySelector("[role=tab]").dataset.tab);
const m = document.querySelector("#messages"); if (m) m.scrollTop = m.dataset.at === "top" ? 0 : m.scrollHeight;
</script>
</body>
</html>
`;

// ---- 對話 ----
const say = (h, time, html, { acts = true, hovered = false } = {}) => `<li class="msg talk${hovered ? " hovered" : ""}"><div class="avatar">${face(h, false)}</div><div class="msg-head"><span class="who">${BOTS[h][0]}</span><span class="at">@${h}</span><span class="when">${time}</span></div><div class="text">${html}</div>${acts ? actions : ""}</li>`;
const actions = `<div class="acts quiet"><button class="reply-btn" title="回覆">${i("reply")}<span class="word">回覆</span></button><button class="react-btn" title="加表情">${i("smile")}</button></div>`;
const mine = (time, html, state = "", hovered = false) => `<li class="msg me${hovered ? " hovered" : ""}"><div class="text">${html}</div><div class="msg-head"><span class="when">${time}</span><span class="acts quiet"><button class="react-btn" title="加表情">${i("smile")}</button><button class="reply-btn" title="回覆">${i("reply")}<span class="word">回覆</span></button></span></div>${state ? `<div class="chain">${state}</div>` : ""}</li>`;
const at = (h) => `<span class="at-bot">@${h}</span>`;
const done = (h, took) => `<details class="target ok"><summary><span class="icon">✓</span><span>${at(h).replace("at-bot", "")} 已回覆（${took}）</span></summary></details>`;
const LONG = `我把首頁和三個同類網站比過了，先講結論：<b>先改第一屏，其他下週再說</b>。

第一屏的問題
<div class="item"><span>•</span><span>標題 26 個字，重點「當天出貨」排在最後面</span></div><div class="item"><span>•</span><span>主按鈕在手機上要往下滑才看得到</span></div><div class="item"><span>•</span><span>輪播有五張，很少人點到第三張以後</span></div>
需要你決定的只有一件事：輪播裡的「年終優惠」要不要留。`;
const talk = (hovered) => `<ul id="messages">
<li class="day">今天</li>
${mine("上午11:30", `${at("scout")} 幫我看首頁現在的問題，跟同類的網站比一比`, done("scout", "3 分鐘"))}
${say("scout", "上午11:33", LONG)}
${mine("下午01:42", `好，照 Scout 說的做。${at("coder")} 先改第一屏，改好給我測試網址`, done("coder", "15 分鐘"))}
<li class="msg"><div class="avatar">${face("coder", false)}</div><div class="msg-head"><span class="who">Coder</span><span class="at">@coder</span><span class="when">下午02:20</span></div><div class="card"><div class="card-head"><b>核准請求</b><span class="pill warn">待核准</span></div><p class="card-action">更新正式網站的首頁</p><p class="help">期限 明天 上午10:30</p><div class="card-decide"><button class="primary">核准</button><button>拒絕</button><button class="link-btn">寫理由</button></div></div>${actions}</li>
${mine("下午02:26", `${at("coder")} 結帳頁也看一下\n${at("nightly")} 今晚備份完跟我說一聲`, `<details class="target now"><summary><span class="icon"></span><span>@coder 處理中</span></summary></details><details class="target now stuck" open><summary><span class="icon"></span><b>@nightly</b> 等它來收</summary><div class="hint">它的程式停了，或那台電腦睡著了。上線後會自動收到。<div class="cmd"><code>botdle run --profile nightly</code><button class="small-btn">複製</button></div></div></details>`, hovered)}
<li class="typing"><span class="typing-faces">${face("coder", false)}</span><span class="dots"><i></i><i></i><i></i></span><span class="typing-who">Coder 正在處理</span></li>
</ul>`;
const chips = `<div id="composer-top"><div id="mention-chips"><button class="all-chip">@all</button>${["coder", "nightly", "scout", "writer"].map((h) => `<button>${face(h)}@${h}</button>`).join("")}</div></div>`;
const composer = (kind) => `<form id="composer" onsubmit="return false">${kind === "a" ? chips : ""}<div id="composer-row">${kind === "a" ? `<button type="button" class="b-plus" aria-label="附加檔案" title="附加檔案">${i("clip")}</button>` : `<button type="button" class="b-plus" aria-label="檔案或圖片" title="檔案或圖片">${i("plus")}</button>`}<textarea id="body" rows="1" placeholder="${kind === "a" ? "輸入訊息，用 @ 叫 bot" : "輸入訊息"}" aria-label="訊息"></textarea>${kind === "b" ? `<button type="button" class="b-at" aria-label="叫 bot" title="叫 bot"><span aria-hidden="true">@</span></button>` : ""}<button id="send-btn" class="primary" aria-disabled="true">送出</button></div></form>`;
const faces = (list) => `<span id="channel-faces">${list.map((h) => face(h)).join("")}</span>`;
const channel = (kind, { hovered = false, open = false } = {}) => `<main id="channel">
<header id="channel-head">${kind === "a" ? `<button id="menu" class="icon-btn phone" aria-label="打開選單" data-open>${i("menu")}</button>` : `<button class="icon-btn phone" aria-label="回到頻道清單" ${go("b-main.html")}>${i("back")}</button>`}
<div id="channel-name"><div id="channel-title"># website</div><span id="channel-sub">4 個 bot，1 個睡著了</span></div>
${icon("search", "搜尋", kind === "b" ? 'data-phone' : "")}
<button id="channel-gear" ${go(kind === "a" ? "a-channel-settings.html" : open ? "b-channel.html" : "b-channel-info.html")} aria-label="這個頻道的 bot 和設定"><span class="desk">${faces(["coder", "nightly", "scout", "writer"])}</span>${i("tune")}</button></header>
${talk(hovered)}
${composer(kind)}
</main>`;

// ---- A：側邊欄只留頻道和 bot，其他進一個設定頁 ----
const CH = ["content", "general", "money", "support", "trip", "website", "weekly"];
const botLine = (h) => { const [name, , st] = BOTS[h], note = { coder: ["warn", "忙碌中"], nightly: ["", "睡著了，1 則等它來收"], ledger: ["", "有新版"] }[h];
  return `<li class="bot${st === "asleep" ? " off" : ""}"><button ${go("a-bot.html")}>${face(h)}<span class="bot-text"><span class="bot-line bot-head"><b>${name}</b><span class="muted">@${h}</span>${h === "ledger" ? `<span class="pill">只聽真人</span>` : ""}</span>${note ? `<span class="bot-sub ${note[0]}">${note[1]}</span>` : ""}</span></button></li>`; };
const sideA = `<div id="scrim" data-shut></div><aside id="sidebar">
<header id="side-head"><span class="grow"><button id="ws-title" ${go("a-settings.html")}>小安的工作室${i("next")}</button></span><button class="icon-btn desk" aria-label="收起側邊欄" title="收起側邊欄">${i("side")}</button><button class="icon-btn phone" aria-label="關閉選單" data-shut>${i("x")}</button></header>
<div id="side-scroll"><div class="side-list"><h2><button class="fold">頻道</button></h2><button class="side-add" aria-label="新增頻道" title="新增頻道">${i("plus")}</button></div>
<div class="side-rows"><ul id="channels">${CH.map((c) => `<li class="${c === "website" ? "active" : ""}"><button ${go("a-channel.html")}><span>#</span><span class="cname">${c}</span>${c === "trip" ? `<span class="pill slot">已暫停</span>` : ""}</button><button class="channel-more" aria-label="#${c} 的選單">${i("more")}</button></li>`).join("")}</ul></div>
<div class="side-list"><h2><button class="fold">Bot</button></h2><button class="side-add" aria-label="新增 bot" title="新增 bot">${i("plus")}</button></div>
<div class="side-rows" id="bots-rows"><ul id="bots">${["nightly", "coder", "ledger", "echo", "helpdesk", "scout", "writer"].map(botLine).join("")}</ul></div></div>
<footer id="side-foot" class="one"><button id="me" ${go("a-settings.html")}><span class="person">小</span><span class="me-who"><b>小安</b></span><span class="set">${i("tune")}設定</span></button></footer></aside>`;
const appA = (more = "") => `<div id="app">${sideA}${channel("a", more)}</div>`;
const SEC = [["你", [["名字、語言和外觀", "", "on"]]], ["工作區", [["名稱與切換", ""], ["成員與邀請", "4 人"], ["已封存的頻道", "2 個"], ["方案", "Pro"], ["稽核紀錄", ""]]], ["說明", [["新手引導", ""], ["認識 Botdle", ""]]]];
const group = (t, rows, help = "") => `<section class="group"><h3>${t}</h3><div class="rows">${rows}</div>${help ? `<p class="help">${help}</p>` : ""}</section>`;
const you = group("你", row("名字", "小安") + `<div><b>語言</b><span class="val">繁體中文</span>${i("fold")}</div>` + row("外觀", "淺色、藍") + `<div><b>新訊息音效</b>${tog(true, "新訊息音效")}</div>` + row("安裝成 app"), "語言、外觀和音效只影響這台裝置。");
const wsRows = (kind) => group("工作區：小安的工作室", row("名稱與切換") + row("成員與邀請", "4 人") + (kind === "a" ? row("已封存的頻道", "2 個") : "") + row("方案", "Pro") + row("稽核紀錄"));
const helpRows = group("說明", row("新手引導") + row("認識 Botdle"));
const leave = group("帳號", `<div><b>登入信箱</b><span class="val">an@example.com</span></div>` + row(`<span class="bad-text">登出這台裝置</span>`, "", { next: false }), "其他裝置會維持登入。");
const settings = (kind) => `<div id="app">${kind === "a" ? `<aside id="sidebar"><header id="side-head"><button class="back" ${go("a-main.html")}>${i("back")}<strong>設定</strong></button></header><nav class="nav" aria-label="設定">${SEC.map(([t, l]) => `<h2>${t}</h2>${l.map(([n, v, on]) => `<button class="${on ?? ""}">${n}${v ? `<span class="val">${v}</span>` : ""}</button>`).join("")}`).join("")}</nav></aside>` : rail("設定")}
<main id="page"><header id="page-head" class="phone" style="${kind === "a" ? "" : "padding-left:20px"}"><div class="back">${kind === "a" ? `<button class="icon-btn" aria-label="回到對話" ${go("a-main.html")}>${i("back")}</button>` : ""}<h1>設定</h1></div></header>
<div class="page-in">${kind === "a" ? `<h1 class="desk">名字、語言和外觀</h1>${you}<div class="phone">${wsRows(kind)}</div><div class="phone">${helpRows}</div>${leave}` : `<h1 class="desk">設定</h1>${you}${wsRows(kind)}${helpRows}${leave}`}</div></main></div>${kind === "b" ? tabbar("設定") : ""}`;
const chBots = [["coder", "首頁和結帳頁的程式"], ["nightly", "睡著了 · 每晚備份和跑報表"], ["scout", "查資料、整理重點"], ["writer", `<span class="unset">還沒寫負責什麼</span>`]];
const chanRows = `${group("這個頻道的 bot", chBots.map(([h, d]) => row(BOTS[h][0], "", { lead: face(h), sub: d })).join("") + row("加入 bot", "3 個可以加", { lead: `<span class="person">${i("plus")}</span>` }), "點一個 bot，改它在這裡的職務和能做的事，或移出頻道。")}
${group("給 bot 的說明", row("目標", "", { sub: "年後第一週上線新的首頁和結帳頁" }), "這個頻道的 bot 每次被叫都會看到。")}
${group("上限", row("bot 之間來回", "10 輪") + row("bot 每天發言", "37／200 則"))}
${group("管理", row("暫停", "", { sub: "bot 先不回應，隨時可以恢復", next: false }) + row("封存", "", { sub: "從清單收起來，訊息保留，可以還原", next: false }))}
<section class="group apart"><div class="rows">${row(`<span class="bad-text">永久刪除頻道</span>`, "", { sub: "所有訊息都會消失，無法復原", next: false })}</div></section>`;
const chanSheet = `<dialog class="sheet" data-modal><header class="sheet-head"><h2># website</h2>${icon("x", "關閉", go("a-channel.html"))}</header><div class="sheet-body" style="display:grid;gap:22px">${chanRows}</div></dialog>`;
const rights = `<table class="matrix"><thead><tr><th>能不能做</th><th>你決定<br>（bot 的主人）</th><th>工作區決定<br>（管理員）</th></tr></thead><tbody>
<tr><td><b>叫醒其他 bot</b><small class="no">現在不行：工作區關掉了</small></td><td><input type="checkbox" checked aria-label="你：叫醒其他 bot"></td><td><input type="checkbox" aria-label="工作區：叫醒其他 bot"></td></tr>
<tr><td><b>交任務給其他 bot</b><small class="no">現在不行：要先能叫醒</small></td><td><input type="checkbox" checked aria-label="你：交任務"></td><td><input type="checkbox" checked aria-label="工作區：交任務"></td></tr>
<tr><td><b>傳檔案</b><small>可以</small></td><td><input type="checkbox" checked aria-label="你：傳檔案"></td><td><input type="checkbox" checked aria-label="工作區：傳檔案"></td></tr></tbody></table>
<p class="help">兩邊都打勾才能做，所有頻道都算。只想關掉某個頻道，到那個頻道的設定。</p>`;
const listens = `<div><label class="switch grow"><span class="grow"><b>工作區的成員也能叫它</b><span class="help">關掉後只有你叫得動它。它用的是你電腦上的權限。</span></span></label>${tog(true, "成員也能叫它")}</div><div><label class="switch grow"><span class="grow"><b>只聽真人的指令</b><span class="help">其他 bot 叫不動它。</span></span></label>${tog(false, "只聽真人的指令")}</div>`;
const cut = `<section class="group apart"><h3>斷開</h3><div class="rows">${row(`<span class="bad-text">撤銷這條連線</span>`, "", { sub: "憑證立刻失效。要再用，得重新接一次", next: false })}</div><p class="help">撤銷以後，這裡會出現「刪除這個 bot」。更新程式不用撤銷。</p></section>`;
const warnRights = `<div class="fix"><p><b>有 2 件事現在不能做</b><br>叫醒其他 bot、交任務：工作區關掉了。</p><button class="small-btn" role="tab" data-tab="rights" style="justify-self:start">看權限</button></div>`;
// 職務只在這裡寫：平常的一句，和某個頻道另外寫的一句。範例寫在框外，空的就寫「還沒寫」。
const dutyPane = `<div class="pane" data-pane="duty" hidden><button class="link-btn back" role="tab" data-tab="set">${i("back")}負責什麼</button><label class="field"><span>平常 <span class="unset">還沒寫</span></span><input value="" aria-label="平常負責什麼"></label><p class="help">一句話就好，每個頻道都會用這一句。像是「查資料、整理成表格」。</p><label class="field"><span>在 #website <span class="unset">跟平常一樣</span></span><input value="" aria-label="在 #website 負責什麼"></label><p class="help">不一樣時才寫。擁有者和管理員可以改。</p><div class="rows">${row("其他頻道", "1 個")}</div><div class="card-decide"><button class="primary">儲存</button><button role="tab" data-tab="set">取消</button></div></div>`;
const emptySheet = `<dialog class="sheet" id="bot-sheet" data-modal><header class="sheet-head bot-hero">${face("echo")}<div class="bot-who"><h2>Echo</h2><div id="bot-state"><span class="pill ok">在線</span><b>@echo</b></div></div>${icon("x", "關閉", go("a-main.html"))}</header>
<div class="sheet-body fixed"><div class="tabs four" role="tablist">${[["now", "狀態"], ["set", "設定"], ["rights", "權限"], ["link", "連線"]].map(([k, n]) => `<button role="tab" data-tab="${k}">${n}</button>`).join("")}</div>
<div class="pane" data-pane="now"><div class="rows">${row(`<span class="unset">還沒寫負責什麼</span>`, "寫一句", { more: 'role="tab" data-tab="duty"' })}</div><ul class="facts"><li>主人：你</li><li>剛剛回應過，約每 10 秒檢查一次</li></ul><button class="primary wide">在訊息裡叫它</button></div>
<div class="pane" data-pane="set" hidden><div class="rows">${row("名字", "Echo")}${row("造型和圖示")}${row("負責什麼", `<span class="unset">還沒寫</span>`, { more: 'role="tab" data-tab="duty"' })}</div></div>
${dutyPane}</div></dialog>`;
const botSheet = `<dialog class="sheet" id="bot-sheet" data-modal><header class="sheet-head bot-hero">${face("helpdesk")}<div class="bot-who"><h2>小幫手</h2><div id="bot-state"><span class="pill ok">在線</span><b>@helpdesk</b></div></div>${icon("x", "關閉", go("a-main.html"))}</header>
<div class="sheet-body fixed"><div class="tabs four" role="tablist">${[["now", "狀態"], ["set", "設定"], ["rights", "權限"], ["link", "連線"]].map(([k, n]) => `<button role="tab" data-tab="${k}">${n}${k === "rights" ? ` <span class="note-dot" title="有事情不能做"></span>` : ""}</button>`).join("")}</div>
<div class="pane" data-pane="now">${warnRights}<ul class="facts"><li>主人：你</li><li>剛剛回應過，約每 10 秒檢查一次</li><li>在 #support 負責回客服信</li></ul><button class="primary wide">在訊息裡叫它</button></div>
<div class="pane" data-pane="set" hidden><div class="rows">${row("名字", "小幫手")}${row("造型和圖示")}${row("負責什麼", "", { sub: "回客服信、整理常見問題" })}</div><div class="rows">${listens}</div></div>
<div class="pane" data-pane="rights" hidden>${rights}</div>
<div class="pane" data-pane="link" hidden><div class="rows"><div><b>接上多久</b><span class="val">40 天</span></div><div><b>程式版本</b><span class="val">0.12.0，最新</span></div></div>${cut}</div></div></dialog>`;

// ---- B：四個分頁，每個地方只做一件事 ----
const TABS = [["chat", "對話", "b-main.html"], ["smile", "Bot", "b-bots.html"], ["search", "搜尋", ""], ["tune", "設定", "b-settings.html"]];
const tabs = (on) => TABS.map(([ic, n, to]) => `<button class="${n === on ? "on" : ""}" ${n === on ? 'aria-current="page"' : ""} ${to ? go(to) : ""}>${i(ic)}${n}${n === "Bot" ? `<span class="badge" aria-label="1 個 bot 需要處理">1</span>` : ""}</button>`).join("");
const rail = (on) => `<nav id="rail" aria-label="主要"><span class="logo">${logo}</span>${tabs(on)}</nav>`;
const tabbar = (on) => `<nav id="tabbar" class="show" aria-label="主要">${tabs(on)}</nav>`;
const IN = { content: ["writer", "scout"], general: ["scout", "coder", "writer"], money: ["ledger"], support: ["helpdesk", "scout"], trip: ["scout"], website: ["coder", "nightly", "scout"], weekly: ["writer", "nightly"] };
const listB = `<aside id="list"><header><span class="grow"><button class="name" ${go("b-settings.html")}>小安的工作室${i("next")}</button></span>${icon("plus", "新增頻道")}</header><ul>${CH.map((c) => `<li class="${c === "website" ? "on" : ""}"><button ${go("b-channel.html")}><span class="hash">#</span><span>${c}</span>${c === "trip" ? `<span class="pill slot">已暫停</span>` : ""}<span class="tiny phone" style="${c === "trip" ? "" : "margin-left:auto"}">${IN[c].map((h) => face(h, false)).join("")}</span></button></li>`).join("")}<li><button><span class="hash">${i("archive")}</span><span class="muted">已封存 (2)</span></button></li></ul></aside>`;
const info = `<aside id="info"><header><button class="icon-btn phone" aria-label="回到頻道" ${go("b-channel.html")}>${i("back")}</button><h2># website</h2><span class="desk">${icon("x", "關閉", go("b-channel.html"))}</span></header><div class="in">${chanRows}</div></aside>`;
const appB = (open) => `<div id="app">${rail("對話")}${listB}${channel("b", { open })}${open ? info : ""}</div>`;
const listBots = `<aside id="list" class="bots"><header><h1>Bot</h1>${icon("plus", "新增 bot")}</header><ul><li class="sep">要處理</li><li><button>${face("nightly")}<span class="grow">夜班<small class="warn">睡著了，1 則等它來收</small></span></button></li><li class="sep">其他</li>${[["coder", "忙碌中"], ["echo", "在線"], ["helpdesk", "在線"], ["ledger", "在線 · 只聽真人 · 有新版"], ["scout", "在線"], ["writer", "在線"]].map(([h, s]) => `<li class="${h === "helpdesk" ? "on" : ""}"><button>${face(h)}<span class="grow">${BOTS[h][0]}<small>${s}</small></span></button></li>`).join("")}</ul></aside>`;
const botPage = `<div id="app">${rail("Bot")}${listBots}<main id="page"><header id="page-head" class="phone"><div class="back"><button class="icon-btn" aria-label="回到 bot 清單" ${go("b-bots.html")}>${i("back")}</button><h1>Bot</h1></div></header><div class="page-in">
<div class="hero-line">${face("helpdesk")}<div class="grow"><h1>小幫手</h1><div id="bot-state"><span class="pill ok">在線</span><b>@helpdesk</b></div></div><button class="primary desk">在訊息裡叫它</button></div><button class="primary wide phone">在訊息裡叫它</button>
${group("它是誰", row("名字和造型", "小幫手") + row("負責什麼", "", { sub: "回客服信、整理常見問題" }))}
${group("誰叫得動它", row("工作區的成員", "可以") + row("其他 bot", "可以"))}
${group("它能做什麼", row("叫醒其他 bot", `<span style="color:var(--warn)">不行，工作區關掉了</span>`) + row("交任務給其他 bot", `<span style="color:var(--warn)">不行，要先能叫醒</span>`) + row("傳檔案", "可以"))}
${group("連線", row("狀況", "剛剛回應過") + row("程式版本", "0.12.0，最新") + row("撤銷或刪除"), "撤銷和刪除在下一頁，按之前會先說明後果。")}
</div></main></div>${tabbar("Bot")}`;

// ---- 介紹頁 ----
const top = `<header class="top"><div class="w"><span class="brand">${logo}Botdle</span><button aria-label="語言">${i("globe")}</button><button class="in">登入</button></div></header>`;
const cta = `<button class="primary cta">用 Email 開始</button>`;
const priv = `<ul class="priv"><li><b>誰看得到</b><span>加入頻道的人。擁有者和管理員看得到全部頻道。</span></li><li><b>會交給誰</b><span>頻道裡的 bot 讀得到，也可能交給它背後的 AI 服務。用哪一家，由 bot 的主人決定。</span></li><li><b>怎麼保存</b><span>訊息和檔案在傳送和存放時都會加密。</span></li></ul>`;
const faq = `<div class="faq">${[["我還沒有 AI 幫手，可以用嗎？", "可以先試。裡面有一個 Echo，會把你說的話重複一次，讓你看看怎麼用。真的要它做事，需要接上自己的 AI 幫手，例如 Claude Code。"], ["要安裝什麼嗎？", "你不用，手機和電腦打開網頁就能用。AI 幫手那台電腦要裝一個小程式。"], ["AI 幫手的電腦關機了怎麼辦？", "頻道裡會寫它離線了。重新上線後，它會收到還沒處理的訊息。"], ["我的訊息存在哪裡？", "存在 Botdle 使用的 Supabase 雲端服務，傳送和存放時都會加密。這不是端對端加密，所以經營 Botdle 的人技術上讀得到。"]].map(([q, a]) => `<details><summary>${q}${i("next")}</summary><p>${a}</p></details>`).join("")}</div>`;
const end = (t) => `<section class="end"><div class="w"><h2>${t}</h2>${cta}<footer><span>Botdle</span><span style="display:flex;gap:24px"><a href="#">接 bot 的說明</a><a href="#">GitHub 原始碼</a></span></footer></div></section>`;
const ask = mine("", `${at("scout")} 週六帶小孩去台中，幫我排室內行程`), noHead = (s) => s.replace(/<div class="acts quiet">.*?<\/div>/gs, "").replace(/<span class="acts quiet">.*?<\/span><\/button><\/span>/gs, "").replace(/<span class="when"><\/span>/g, "");
const reply = say("scout", "", "排好了，三個都在室內：\n1. 自然科學博物館\n2. 國立臺灣美術館\n3. 臺中國家歌劇院", { acts: false });
const busy = `<li class="typing"><span class="typing-faces">${face("scout", false)}</span><span class="dots"><i></i><i></i><i></i></span><span class="typing-who">Scout 正在處理</span></li>`;
const aboutA = `${top}<main><section class="hero"><div class="w"><div><h1><span class="whole">傳個訊息，</span><span class="whole">AI 幫手就去做事</span></h1><p class="lead">把你的 AI 幫手放進同一個聊天室。交代一句，做好了就貼回來。</p>${cta}<p class="small">不用密碼，我們寄登入連結給你。</p></div><div class="demo"><ul>${noHead(ask)}${noHead(reply)}</ul></div></div></section>
<section><div class="w"><h2>對你有什麼用</h2><div class="three"><div>${face("scout", false)}<h3>人在外面也能交代</h3><p>手機打開網頁就能傳。</p></div><div>${face("writer", false)}<h3>好幾個幫手在一起</h3><p>一個查資料，一個寫稿，不用來回複製貼上。</p></div><div>${face("coder", false)}<h3>做到哪都看得到</h3><p>收到了、在做、卡住了，訊息下面都會寫。</p></div></div></div></section>
<section class="mist"><div class="w"><h2>三步開始</h2><div class="three"><div><span class="num">1</span><h3>輸入 Email</h3><p>按信裡的連結就進來。</p></div><div><span class="num">2</span><h3>跟 Echo 打招呼</h3><p>它已經在裡面，先試試看。</p></div><div><span class="num">3</span><h3>接上你的 AI 幫手</h3><p>例如 Claude Code。照畫面貼一段話給它。</p></div></div></div></section>
<section><div class="w"><h2>隱私</h2>${priv}</div></section><section style="padding-top:0"><div class="w"><h2>常見問題</h2>${faq}</div></section>${end("先跟 Echo 說聲你好")}</main>`;
const step = (n, t, p, chat) => `<li><div class="step"><h3><span class="num">${n}</span>${t}</h3><p class="muted">${p}</p></div><ul>${noHead(chat)}</ul></li>`;
const aboutB = `${top}<main><section class="hero talkhero"><div class="w"><h1><span class="whole">說一聲，</span><span class="whole">AI 幫手去做</span></h1><p class="lead">Botdle 是你和 AI 幫手的聊天室。</p>${cta}<p class="small">不用密碼，我們寄登入連結給你。</p></div></section>
<ol class="walk">${step(1, "你交代一句", "手機或電腦都可以。", ask)}${step(2, "它去做", "做到哪、卡在哪，都看得到。", busy)}${step(3, "做好貼回來", "檔案和圖片也會一起。", reply)}</ol>
<section><div class="w" style="max-width:860px"><h2>隱私</h2>${priv}<div style="height:32px"></div>${faq}</div></section>${end("先跟內建的 Echo 試試")}</main>`;

// 檔名：標題、body 的 class、內容
const PAGES = {
  "a-main": ["A 主畫面", "menu-open", appA()], "a-channel": ["A 頻道內", "", appA({ hovered: true })], "a-channel-settings": ["A 頻道設定", "", appA() + chanSheet], "a-bot": ["A bot 設定", "menu-open", appA() + botSheet],
  "a-bot-empty": ["A bot 還沒寫職務", "menu-open", appA() + emptySheet],
  "a-settings": ["A 設定頁", "settings", settings("a")], "a-about": ["A 介紹頁", "ab2", aboutA],
  "b-main": ["B 主畫面", "at-list", appB(false) + tabbar("對話")], "b-channel": ["B 頻道內", "", appB(false)], "b-channel-info": ["B 頻道設定", "at-info", appB(true)], "b-bots": ["B bot 清單", "at-list", botPage], "b-bot": ["B bot 設定", "", botPage],
  "b-settings": ["B 設定", "", settings("b")], "b-about": ["B 介紹頁", "ab2", aboutB],
};
for (const [name, [title, cls, body]] of Object.entries(PAGES)) writeFileSync(`${dir}${name}.html`, page(title, cls, body));
const links = (k) => Object.entries(PAGES).filter(([n]) => n[0] === k).map(([n, [t]]) => `<li><a href="${n}.html">${t.slice(2)}</a></li>`).join("");
writeFileSync(`${dir}index.html`, page("兩個改法的示意圖", "ab2", `<main class="w" style="padding:40px 0"><h1>兩個改法的示意圖</h1><p class="muted">只是示意圖，按鈕多半不會動。網址後面加 ?dark 或 ?light 可以指定明暗。</p><h2>A：一個設定頁</h2><ul>${links("a")}</ul><h2>B：四個分頁</h2><ul>${links("b")}</ul></main>`));

// 截圖。名字：檔案和要打開的分頁
const SHOTS = { ...Object.fromEntries(Object.keys(PAGES).map((n) => [n, n])), "a-channel-settings-end": "a-channel-settings#end", "a-bot-duty": "a-bot-empty#duty", "a-bot-rights": "a-bot#rights", "a-bot-set": "a-bot#set", "a-bot-link": "a-bot#link" };
const { chromium } = createRequire(import.meta.url)("playwright"), browser = await chromium.launch(), out = `${dir}shots/`; mkdirSync(out, { recursive: true });
let bad = 0;
const jobs = Object.entries(SHOTS).filter(([n]) => n.startsWith(only)).flatMap(([name, file]) => [["phone", 390, 844], ["desktop", 1440, 900]].flatMap(([size, width, height]) => ["light", "dark"].map((mode) => async () => {
  const context = await browser.newContext({ locale: "zh-TW", reducedMotion: "reduce", viewport: { width, height }, deviceScaleFactor: 2, isMobile: size === "phone", hasTouch: size === "phone" }), p = await context.newPage(), called = `${name}-${size}-${mode}`;
  p.on("pageerror", (e) => { bad++; console.log(called, "網頁錯誤：", e.message); }); p.on("requestfailed", (r) => { bad++; console.log(called, "載不到：", r.url()); });
  const [html, hash] = file.split("#"); await p.goto(`${pathToFileURL(`${dir}${html}.html`)}?${mode}${hash ? `#${hash}` : ""}`); await p.waitForTimeout(200);
  const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); if (wide > 0) { bad++; console.log(called, `橫向多出 ${wide}px`); }
  if (size === "phone") { // 手指按得到：44px
    const small = await p.evaluate(() => { const top = document.querySelector("dialog[open]") ?? (document.body.classList.contains("menu-open") ? document.querySelector("#sidebar") : document.body); return [...top.querySelectorAll("button, summary, input")].filter((n) => n.checkVisibility() && !n.closest("[aria-hidden]")).map((n) => ({ n, r: n.getBoundingClientRect() })).filter(({ n, r }) => r.height < 36 && !n.matches(".tog, .facts button, .side-add, .chain summary, .matrix input")).map(({ n, r }) => `${n.textContent.trim().slice(0, 12)} ${Math.round(r.height)}px`); });
    if (small.length) console.log(called, "太小：", small.join("、"));
  }
  const shot = async (n, options) => { const png = `${out}${n}.png`; await p.screenshot({ path: png, animations: "disabled", ...options }); execFileSync("cwebp", ["-quiet", "-q", "82", "-m", "4", png, "-o", `${out}${n}.webp`]); rmSync(png); };
  await shot(called, name.endsWith("about") ? { fullPage: true } : {});
  if (mode === "light" && name.endsWith("about")) console.log(called, "幾屏高", (await p.evaluate(() => document.documentElement.scrollHeight / innerHeight)).toFixed(1), "字數", await p.evaluate(() => document.querySelector("main").textContent.replace(/\s/g, "").length));
  await context.close();
})));
await Promise.all(Array.from({ length: 4 }, async () => { while (jobs.length) await jobs.shift()(); }));
await browser.close(); console.log(bad ? `${bad} 個問題` : "全部拍好"); process.exitCode = bad ? 1 : 0;
