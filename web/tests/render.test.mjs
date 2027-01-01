// Render test for web/app.js with a mocked Supabase client and hub API.
//   cd web/tests && npm install jsdom@25 && node render.test.mjs
import { JSDOM } from "jsdom";
import crypto from "crypto";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-web-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const dom = new JSDOM(html, { url: "http://localhost:3000/?pair=BCDF-GHJK", pretendToBeVisual: true });
const w = dom.window;
for (const k of ["window", "document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = k === "window" ? w : w[k];
w.HTMLFormElement.prototype.requestSubmit = function () { this.dispatchEvent(new w.Event("submit", { cancelable: true })); };
const now = Date.now(), iso = (s) => new Date(now - s * 1000).toISOString();
const U = "u1", WS = "ws1", CH = "ch1", A = "a1", C1 = "c1", C2 = "c2";
const tables = {
  channels: [{ id: CH, name: "general", workspace_id: WS, hop_limit: 10 }],
  agents: [{ id: A, handle: "echo", display_name: "Echo Bot", workspace_id: WS }, { id: "a2", handle: "echo2", display_name: "Echo Bot（內建）", workspace_id: WS }, { id: "a3", handle: "muse", display_name: "Muse", workspace_id: WS, human_only: true }, { id: "a4", handle: "orca", display_name: "Orca", workspace_id: WS },
    { id: "a5", handle: "never-on", display_name: "Never On", workspace_id: WS },
    { id: "a6", handle: "deleted-0123456789ab", deleted_handle: "old-bot", display_name: "Old Bot", workspace_id: WS, archived_at: iso(3000), deleted_at: iso(3000) }],
  connectors: [
    { id: C1, agent_id: A, mode: "polling", status: "connected", last_poll_at: iso(5), observed_poll_interval_seconds: 25, can_wake_session: false, version: "botdle-py/0.9.1" },
    { id: C2, agent_id: A, mode: "polling", status: "revoked", last_poll_at: iso(900) },
    { id: "c3", agent_id: "a2", mode: "polling", status: "connected", last_heartbeat_at: iso(10), capabilities: ["echo", "hosted"], version: "botdle-py/0.1.0" },
    { id: "c4", agent_id: "a3", mode: "polling", status: "connected", last_poll_at: iso(40), capabilities: ["mcp"], version: "botdle-py/0.1.0" },
    { id: "c5", agent_id: "a4", mode: "polling", status: "connected", capabilities: [], version: "botdle-py/0.10.0" }],
  channel_members: [{ id: "m1", kind: "agent", agent_id: A, channel_id: CH }],
  messages: [
    { id: "msg1", sender_kind: "human", sender_user_id: U, body: "@echo hi", created_at: iso(60), hop: 0 },
    { id: "msg2", sender_kind: "agent", sender_agent_id: A, body: "echo: hi", created_at: iso(55), hop: 1 },
    { id: "msg3", sender_kind: "human", sender_user_id: U, body: "@echo still there?", created_at: iso(30), hop: 0 },
    { id: "msg4", sender_kind: "human", sender_user_id: U, body: "@echo revoked", created_at: iso(20), hop: 0 },
    { id: "msg5", sender_kind: "agent", sender_agent_id: "a6", body: "from a bot that is gone now", created_at: iso(10), hop: 0 }],
  message_state_log: [
    { id: 1, message_id: "msg1", state: "published", at: iso(60) },
    { id: 2, message_id: "msg1", connector_id: C1, state: "dispatched", at: iso(60), detail: { agent_id: A } },
    { id: 3, message_id: "msg1", connector_id: C1, state: "delivered", at: iso(58) },
    { id: 4, message_id: "msg1", connector_id: C1, state: "accepted", at: iso(58) },
    { id: 5, message_id: "msg1", connector_id: C1, state: "processing", at: iso(57) },
    { id: 6, message_id: "msg1", connector_id: C1, state: "replied", at: iso(55) },
    { id: 7, message_id: "msg2", state: "published", at: iso(55) },
    { id: 8, message_id: "msg3", state: "published", at: iso(30) },
    { id: 9, message_id: "msg3", connector_id: C1, state: "dispatched", at: iso(30), detail: { agent_id: A } },
    { id: 10, message_id: "msg4", state: "published", at: iso(20) },
    { id: 11, message_id: "msg4", connector_id: C2, state: "dispatched", at: iso(20) },
    { id: 12, message_id: "msg4", connector_id: C2, state: "failed", reason_code: "revoked", at: iso(19) }],
  delivery_events: [{ id: 9, message_id: "msg3", connector_id: C1, state: "dispatched" }],
};
const inserts = [], updates = [], uploads = [];
let signedUrls = {}, slotMime = null; // slotMime: the type the hub answers with
function builder(t) {
  const rows = () => { const r = structuredClone(tables[t] ?? []); return t === "messages" ? r.reverse() : r; };
  const q = { then: (res, rej) => Promise.resolve({ data: rows(), error: null }).then(res, rej) };
  for (const m of ["select", "eq", "is", "order", "limit", "gte", "in", "delete"]) q[m] = () => q;
  q.insert = (row) => { inserts.push([t, row]); return q; };
  q.update = (row) => { updates.push([t, row]); if (t === "channels") Object.assign(tables.channels[0], row); /* the page reads it again by itself */ q.then = (res, rej) => Promise.resolve({ data: [{ id: CH, ...row }], error: null }).then(res, rej); return q; };
  return q;
}
let authCb, client;
globalThis.__mock = {
  createClient: () => (client = {
    from: builder,
    auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => authCb("SIGNED_OUT", null), signInWithOtp: async () => ({}) },
    channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
    removeChannel: () => {},
    storage: { from: (bucket) => ({ uploadToSignedUrl: async (p, token, file, opts) => { uploads.push({ bucket, p, token, file, opts }); return { data: { path: p }, error: null }; } }) },
  }),
};
const workspace = { id: WS, name: "My Botdle", owner_id: U };
const hubCalls = [];
const stored = {}; // signed URL -> bytes "Storage" serves
let head = () => ({ status: 200 }); // whether a file of this page is still online
globalThis.fetch = async (url, opts) => {
  if (opts?.method === "HEAD") return head();
  if (url in stored) return new Response(stored[url]);
  if (url.endsWith("/main/connector/botdle.py")) return new Response('#!/usr/bin/env python3\nVERSION = "botdle-py/0.10.0"\n');
  hubCalls.push([url, JSON.parse(opts.body || "{}")]);
  const path = url.split("/functions/v1/api")[1];
  const body = path === "/owner/bootstrap" ? { workspace }
    : path === "/owner/pair/lookup" ? { requested_name: "Echo Bot", requested_mode: "polling", capabilities: ["echo"], connector_version: "py", expires_at: iso(-200) }
    : path === "/owner/pair/approve" ? { agent: { handle: "echo-bot" } }
    : path.endsWith("/human-only") ? { human_only: JSON.parse(opts.body).human_only, failed_events: 2 }
    : path === "/owner/hosted-echo" ? { created: false }
    : path === "/owner/attachments/urls" ? { urls: signedUrls, expires_in: 3600 }
    : path === "/owner/attachments" ? (() => { const b = JSON.parse(opts.body), p = `ws1/ch1/0000-${b.name}`;
        return { path: p, token: "uptok", attachment: { path: p, name: b.name, mime: slotMime ?? b.mime, size: b.size } }; })()
    : path === "/owner/connect" ? { connect_code: `bdd_code${hubCalls.length}`, agent: { handle: JSON.parse(opts.body).handle, display_name: "Jobs" }, expires_at: iso(-1800), joins_existing: JSON.parse(opts.body).handle === "echo" } : {};
  return { ok: true, json: async () => body };
};
let src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";');
src = src.replace("setInterval(", "((f) => { globalThis.__tick = f; })(");
// The words come from the real language files, in Chinese whatever this computer speaks.
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(dir + "i18n.js", path.join(tmp, "i18n.js"));
fs.cpSync(dir + "faces.js", path.join(tmp, "faces.js"));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await new Promise((r) => setTimeout(r, 300));
const d = w.document;
const results = [];
const check = (n, ok, info) => { results.push(ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : "  " + info)); };
check("app visible after sign-in", !d.getElementById("app").hidden && d.getElementById("login").hidden);
check("workspace name shown", d.getElementById("ws-name").textContent === "My Botdle");
check("channel list", d.getElementById("channels").textContent.includes("# general"));
const row = (h) => [...d.querySelectorAll("#bots li.bot")].find((li) => li.textContent.includes(`@${h}`) && !li.textContent.includes(`@${h}2`));
// Tap a bot in the list: its sheet, with its status and everything to manage it.
const sheet = (h) => { row(h).click(); return d.getElementById("bot-body"); };
const answer = async (yes = true) => { d.getElementById(yes ? "ask-yes" : "ask-no").click(); await new Promise((r) => setTimeout(r, 50)); };
check("a bot's line says how it is, without opening it", row("echo").textContent.includes("在線") && row("echo").textContent.includes("1 則等它來收") && row("echo").querySelector(".face .dot.ok"), row("echo").textContent);
const bots = row("echo").textContent + sheet("echo").textContent;
check("tapping a bot opens its sheet", d.getElementById("bot-sheet").open && d.getElementById("bot-title").textContent === "Echo Bot");
check("bot listed online, revoked history folded into 管理", bots.includes("Echo Bot") && bots.includes("在線") && bots.includes("以前中斷過 1 個連線"), bots);
check("poll interval disclosed", bots.includes("約每 25 秒檢查一次"), bots);
check("pending count shown", bots.includes("有 1 則等它來收"), bots);
const msgs = [...d.querySelectorAll("#messages .msg")];
check("5 messages rendered", msgs.length === 5, msgs.length);
const t = msgs.map((m) => m.textContent);
check("full chain shown for replied message", t[0].includes("已送出") && t[0].includes("bot 收到了") && t[0].includes("交給 bot 了") && t[0].includes("處理中") && t[0].includes("已回覆"), t[0]);
check("waiting message says it waits for the bot", t[2].includes("@echo 等它來收（約每 25 秒檢查一次）"), t[2]);
check("revoked message explains cause and fix in Chinese", t[3].includes("失敗：這個 bot 的連線已經中斷") && t[3].includes("點這個 bot，看怎麼重新接上"), t[3]);
check("the reason is said in words, without the code of it", !/· [a-z_]+/.test(t[3]), t[3]);
check("replied message is one short line, steps folded", /✓@echo 已回覆（\d+ 秒）/.test(t[0]) && msgs[0].querySelector(".chain details.more:not([open])"), t[0]);
check("message time is hours:minutes only", !/\d+:\d+:\d+/.test(msgs[1].querySelector(".when").textContent), msgs[1].querySelector(".when").textContent);
check("agent reply attributed", t[1].startsWith("Echo Bot @echo"), t[1]);
check("message from a deleted bot says so", t[4].includes("Old Bot（已刪除的 bot）") && !t[4].includes("deleted-0123"), t[4]);
check("deleted bot is not in the Bots list", !d.getElementById("bots").textContent.includes("Old Bot"));
const writing = d.getElementById("body"); writing.focus(); writing.value = "@"; writing.dispatchEvent(new w.Event("input", { bubbles: true }));
check("typing @ offers the channel's bot", d.getElementById("mention-list").textContent.includes("@echo"));
writing.value = ""; writing.dispatchEvent(new w.Event("input", { bubbles: true }));
check("pair code from URL looked up", hubCalls.some(([u, b]) => u.endsWith("/owner/pair/lookup") && b.user_code === "BCDF-GHJK"));
check("pair review shown with handle", !d.getElementById("pair-review").hidden && d.getElementById("pair-handle").value === "echo-bot", d.getElementById("pair-handle").value);
d.getElementById("pair-approve").click();
await new Promise((r) => setTimeout(r, 50));
const ap = hubCalls.find(([u]) => u.endsWith("/owner/pair/approve"));
check("approve sends workspace, handle and current channel", ap && ap[1].workspace_id === WS && ap[1].handle === "echo-bot" && ap[1].channel_ids[0] === CH, JSON.stringify(ap));
d.getElementById("body").value = "@echo hello";
d.getElementById("composer").dispatchEvent(new w.Event("submit", { cancelable: true }));
await new Promise((r) => setTimeout(r, 50));
const ins = inserts.find(([tb]) => tb === "messages");
check("send inserts a human message with idempotency key", ins && ins[1].body === "@echo hello" && ins[1].sender_user_id === U && ins[1].idempotency_key, JSON.stringify(ins));
sheet("echo").querySelector("button.danger").click();
await answer(false);
check("revoke asks first and does nothing on cancel", d.getElementById("ask-title").textContent.includes("@echo") && !d.getElementById("ask").open && !hubCalls.some(([u]) => u.includes("/revoke")));
sheet("echo").querySelector("button.danger").click();
await answer();
check("revoke calls the owner endpoint", hubCalls.some(([u]) => u.endsWith(`/owner/connectors/${C1}/revoke`)));
check("hosted bot labelled as running in the cloud", sheet("echo2").textContent.includes("內建，跑在雲端"));
check("add-hosted button offered when it is not in the channel", !d.getElementById("add-hosted-echo").hidden);
d.getElementById("add-hosted-echo").click();
await new Promise((r) => setTimeout(r, 50));
check("add-hosted calls the owner endpoint with the channel", hubCalls.some(([u, b]) => u.endsWith("/owner/hosted-echo") && b.channel_ids[0] === CH));
const hop = d.querySelector("#channel-settings input.hop-limit");
check("hop limit setting shows the channel's value", hop && hop.value === "10", hop && hop.value);
hop.value = "12"; hop.dispatchEvent(new w.Event("change"));
await new Promise((r) => setTimeout(r, 50));
check("changing it updates the channel", updates.some(([t, r]) => t === "channels" && r.hop_limit === 12), JSON.stringify(updates));
hop.value = "30"; hop.dispatchEvent(new w.Event("change"));
await new Promise((r) => setTimeout(r, 50));
check("out-of-range value is refused and reset", updates.length === 1 && hop.value === "12", hop.value);
check("MCP bot labelled as not answering an @ at once", sheet("muse").textContent.includes("被 @ 通常不會馬上回"), sheet("muse").textContent);
check("a bot that took its credential but never ran says so", row("orca").textContent.includes("還沒啟動") && sheet("orca").textContent.includes("~/.local/bin/botdle run --profile orca --claude") && !/--(hermes|command|echo)/.test(sheet("orca").textContent), sheet("orca").textContent);
check("the list itself has no dangerous buttons", !d.querySelector("#bots button.danger"));
const handles = ["echo", "echo2", "muse", "orca", "never-on"];
const delBtn = (h) => [...sheet(h).querySelectorAll("button.danger")].find((b) => b.textContent === "刪除這個 bot");
check("only the never-connected bot offers delete", handles.filter(delBtn).join() === "never-on", handles.filter(delBtn).join());
{ const c = [...sheet("orca").querySelectorAll("code")].find((x) => x.textContent === "~/.local/bin/botdle run --profile orca --claude");
  check("a command and its copy button share one row", c?.parentNode.className === "cmd" && c.parentNode.querySelector("button")?.textContent === "複製", c?.parentNode.className); }
check("connected bots say to revoke before deleting", sheet("echo").textContent.includes("要刪除這個 bot，也要先中斷連線"));
delBtn("never-on").click();
const asked = d.getElementById("ask-title").textContent + d.getElementById("ask-text").textContent;
await answer(false);
check("delete asks first and does nothing on cancel", asked.includes("刪除 @never-on") && asked.includes("連線碼會馬上作廢") && asked.includes("不能復原") && !hubCalls.some(([u]) => u.includes("/owner/agents/")), asked);
delBtn("never-on").click();
await answer();
check("delete calls the owner endpoint for that bot", hubCalls.some(([u]) => u.endsWith("/owner/agents/a5/delete")));
check("only the human-only bot carries the label", d.querySelectorAll("#bots .pill.only").length === 1 && row("muse").querySelector(".pill.only")?.textContent === "只聽真人", row("muse").textContent);
const hint = (h) => sheet(h).querySelector(".update");
check("an outdated connector shows 有新版 with the one-line command and no new code needed", hint("echo")?.textContent.includes("有新版 0.10.0")
  && hint("echo").querySelector("code").textContent === "curl -fsSL https://weiting-tw.github.io/Botdle/install.sh | sh" && hint("echo").textContent.includes("不用新的連線碼")
  && row("echo").textContent.includes("有新版"), sheet("echo").textContent);
check("no update hint for a current, MCP, built-in or never-connected bot", ["orca", "muse", "echo2", "never-on"].every((h) => !hint(h) && !row(h).textContent.includes("有新版")));
const noNeed = (h) => sheet(h).textContent.includes("只是要更新的話，不用中斷連線，也不用刪除");
check("the sheet says updating needs no revoke, only where there is a connector to update", noNeed("echo") && noNeed("orca") && !noNeed("muse") && !noNeed("echo2"));
const humanOnly = (h) => sheet(h).querySelector("input.human-only");
check("the owner sees the current setting on each bot", humanOnly("muse")?.checked === true && humanOnly("orca")?.checked === false && humanOnly("never-on")?.checked === false);
const box = humanOnly("orca"); box.checked = true; box.dispatchEvent(new w.Event("change"));
await new Promise((r) => setTimeout(r, 50));
check("ticking it calls the owner endpoint for that bot", hubCalls.some(([u, b]) => u.endsWith("/owner/agents/a4/human-only") && b.human_only === true));
check("and says how many waiting messages failed", d.getElementById("toast").textContent.includes("@orca") && d.getElementById("toast").textContent.includes("2 則"), d.getElementById("toast").textContent);
workspace.owner_id = "someone-else"; tables.agents[3].human_only = true;
d.dispatchEvent(new w.Event("visibilitychange")); // read again: the read after the tick may have been before this
await new Promise((r) => setTimeout(r, 400));
check("someone who is not the owner sees the label but no setting", row("orca").textContent.includes("只聽真人") && !sheet("orca").querySelector("input.human-only"), row("orca").textContent);
workspace.owner_id = U;
check("channel settings are closed until their button is pressed", !d.getElementById("channel-sheet").open);
d.getElementById("channel-gear").click();
check("the button opens hop limit and the bots in and out of the channel", d.getElementById("channel-sheet").open && d.querySelector("#channel-settings .hop-limit") && d.querySelectorAll("#channel-bots [data-row=rows] > button").length === 2 && d.querySelectorAll("#channel-add .add-bot").length === 4,
  d.getElementById("channel-bots").textContent);
d.querySelector("#channel-add .add-bot").click();
await new Promise((r) => setTimeout(r, 50));
check("加入 puts that bot in this channel", inserts.some(([t, r]) => t === "channel_members" && r.channel_id === CH && r.agent_id === "a2"));
d.querySelector("#channel-sheet .sheet-close").click();
check("✕ closes the sheet", !d.getElementById("channel-sheet").open);
// Making a channel, with its bots at once.
d.getElementById("new-open").click();
const submitNew = async (name) => { d.getElementById("new-channel-name").value = name; d.getElementById("new-channel").dispatchEvent(new w.Event("submit", { cancelable: true })); await new Promise((r) => setTimeout(r, 100)); };
await submitNew("旅行");
check("a channel name the database refuses is explained in the sheet", d.getElementById("new-sheet").open && d.getElementById("new-channel-msg").textContent.includes("英文小寫") && !inserts.some(([t]) => t === "channels"));
d.querySelector('#new-channel-bots input[value="a3"]').checked = true;
await submitNew(" Book Club ");
check("spaces and capitals in the name are fixed", inserts.find(([t]) => t === "channels")?.[1].name === "book-club", JSON.stringify(inserts.find(([t]) => t === "channels")));
check("the picked bots join the new channel", inserts.some(([t, r]) => t === "channel_members" && Array.isArray(r) && r.length === 1 && r[0].agent_id === "a3"), JSON.stringify(inserts.at(-1)));
check("and the sheet closes", !d.getElementById("new-sheet").open);
check("MCP address shown", d.getElementById("mcp-url").textContent === "https://x.supabase.co/functions/v1/mcp");
d.getElementById("add-sheet").open = false;
d.getElementById("add-open").click();
check("新增 bot first asks how the bot connects", d.getElementById("add-sheet").open && !d.getElementById("add-pick").hidden && d.getElementById("add-code").hidden && d.getElementById("add-mcp").hidden);
d.getElementById("pick-code").click();
check("then shows only that way, with a way back", d.getElementById("add-pick").hidden && !d.getElementById("add-code").hidden && !d.getElementById("add-back").hidden);
check("connect form pre-checks the current channel", d.querySelector("#connect-channels input:checked")?.value === CH);
d.getElementById("connect-name").value = "Jobs Bot"; d.getElementById("connect-name").dispatchEvent(new w.Event("input"));
check("the preview shows the name and @handle", d.getElementById("connect-preview").textContent === "Jobs Bot@jobs-bot", d.getElementById("connect-preview").textContent);
check("handle follows the name", d.getElementById("connect-handle").value === "jobs-bot", d.getElementById("connect-handle").value);
d.getElementById("connect-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
await new Promise((r) => setTimeout(r, 50));
const cc = hubCalls.filter(([u]) => u.endsWith("/owner/connect"));
check("connect sends workspace, handle, name and channels",
  cc.length === 1 && cc[0][1].workspace_id === WS && cc[0][1].handle === "jobs-bot" && cc[0][1].display_name === "Jobs Bot" && cc[0][1].channel_ids[0] === CH, JSON.stringify(cc));
const cmd = d.getElementById("connect-cmd").textContent;
check("result replaces the form and waits for the bot", d.getElementById("connect-form").hidden && d.getElementById("connect-status").textContent === "等 @jobs-bot 連上…", d.getElementById("connect-status").textContent);
{
  const full = [...d.querySelectorAll("#connect-howto .full-text")], steps = [...d.querySelectorAll("#way-prompt .do-steps > li")].map((li) => (li.querySelector(".copy") ?? li).textContent);
  check("the long texts are folded under their copy buttons, in three steps", full.length === 2 && full.every((x) => !x.open && x.querySelector("summary").textContent === "看全文" && x.querySelector("pre.copyable"))
    && steps.join("|") === "複製這段話|貼給你的 bot|它會先說明要做什麼，你同意後就會連上", steps.join("|"));
  check("outside the folded text: there is a code in it, until when, once, and what a new one does to it", /^裡面有連線碼：.+ 前有效，只能用一次。換一組新的碼，這組就會失效。$/.test(d.getElementById("connect-note").textContent) && !d.getElementById("connect-note").closest("details"), d.getElementById("connect-note").textContent);
}
check("the steps are at the second, and the code can't be left by mistake", d.querySelectorAll("#add-steps .on").length === 2 && d.getElementById("add-back").hidden);
check("while it waits the button only closes the sheet, it does not say 完成", d.getElementById("connect-done").textContent === "先關掉");
d.getElementById("connect-done").click();
check("closing keeps the code", !d.getElementById("add-sheet").open && d.getElementById("connect-cmd").textContent === cmd);
d.getElementById("add-open").click();
check("新增 bot comes back to the waiting code", d.getElementById("add-sheet").open && !d.getElementById("add-code").hidden && d.getElementById("add-pick").hidden && !d.getElementById("connect-other").hidden);
check("the code stands out in the sentence", /^bdd_code\d+$/.test(d.querySelector("#connect-prompt b")?.textContent ?? ""));
const other = d.getElementById("way-other");
check("the sentence for the agent is shown first, with a link to the command", !d.getElementById("way-prompt").hidden && d.getElementById("way-cmd").hidden && other.textContent === "改成自己跑指令", other.textContent);
other.click();
check("the link shows the command, and leads back", d.getElementById("way-prompt").hidden && !d.getElementById("way-cmd").hidden && other.textContent === "改成貼一段話給它"
  && d.querySelector("#way-cmd .do-steps > li:last-child").textContent === "在那台電腦的終端機貼上，按 Enter", other.textContent);
other.click();
check("... to the sentence", !d.getElementById("way-prompt").hidden && d.getElementById("way-cmd").hidden);
check("button is back to normal after creating", !d.getElementById("connect-submit").disabled);
check("one-line command with the code is shown",
  !d.getElementById("connect-result").hidden && /^curl -fsSL https:\/\/weiting-tw\.github\.io\/Botdle\/install\.sh \| sh -s -- bdd_code\d+$/.test(cmd), cmd);
check("agent prompt points at llms.txt with the code", /llms\.txt\n[^]*\nbdd_code\d+\n/.test(d.getElementById("connect-prompt").textContent), d.getElementById("connect-prompt").textContent);
const runHelp = () => d.getElementById("connect-run-help").textContent;
check("the menu of ways to run has short names, and a sentence on the picked one", [...d.getElementById("connect-run").options].every((o) => o.textContent.length <= 22) && runHelp().includes("還要在那台電腦啟動它"), runHelp());
const sel = d.getElementById("connect-run"); sel.value = "--hermes --autostart"; sel.dispatchEvent(new w.Event("change"));
check("the sentence follows the pick", runHelp().includes("電腦重開"), runHelp());
check("picking Hermes adds the flags", d.getElementById("connect-cmd").textContent.endsWith(" --hermes --autostart"), d.getElementById("connect-cmd").textContent);
check("picking Hermes names path A and the full line in the agent prompt",
  /A 路徑[^]*install\.sh \| sh -s -- bdd_code\d+ --hermes --autostart/.test(d.getElementById("connect-prompt").textContent), d.getElementById("connect-prompt").textContent);
sel.value = "--claude --interval 10 --autostart"; sel.dispatchEvent(new w.Event("change"));
check("picking Claude Code adds --claude --interval 10 --autostart",
  d.getElementById("connect-cmd").textContent.endsWith(" --claude --interval 10 --autostart"), d.getElementById("connect-cmd").textContent);
d.getElementById("connect-again").click();
await new Promise((r) => setTimeout(r, 50));
const cc2 = hubCalls.filter(([u]) => u.endsWith("/owner/connect"));
check("regenerate asks for a new code for the same bot", cc2.length === 2 && cc2[1][1].handle === "jobs-bot" && d.getElementById("connect-cmd").textContent !== cmd);
tables.agents.push({ id: "a9", handle: "jobs-bot", display_name: "Jobs Bot", workspace_id: WS });
tables.connectors.push({ id: "c9", agent_id: "a9", mode: "polling", status: "connected", paired_at: new Date().toISOString(), capabilities: [] });
d.dispatchEvent(new w.Event("visibilitychange"));
await new Promise((r) => setTimeout(r, 400));
check("connect status says credential taken but not running, with the command", d.getElementById("connect-status").textContent.includes("接上了，還沒啟動") && d.getElementById("connect-status").textContent.includes("botdle run --profile jobs-bot --claude"), d.getElementById("connect-status").textContent);
tables.connectors.find((c) => c.id === "c9").last_poll_at = new Date().toISOString();
d.dispatchEvent(new w.Event("visibilitychange"));
await new Promise((r) => setTimeout(r, 400));
check("connect status turns green once it runs and offers a greeting", d.getElementById("connect-status").textContent.includes("✓ @jobs-bot 已連上") && d.getElementById("connect-status").textContent.includes("打招呼"), d.getElementById("connect-status").textContent);
check("then the button says 完成, and there is no way to another bot left", d.getElementById("connect-done").textContent === "完成" && d.getElementById("connect-other").hidden);
d.querySelector("#connect-status button.primary").click();
await new Promise((r) => setTimeout(r, 100));
check("and closes the sheet", !d.getElementById("add-sheet").open);
check("greeting closes the panel and fills the composer", d.getElementById("body").value.startsWith("@jobs-bot ") && !d.getElementById("connect-form").hidden && d.getElementById("connect-result").hidden, d.getElementById("body").value);
d.querySelectorAll("#connect-channels input").forEach((i) => (i.checked = false));
d.getElementById("connect-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
await new Promise((r) => setTimeout(r, 50));
Object.defineProperty(globalThis, "navigator", { value: { clipboard: { writeText: async (t) => { globalThis.__copied = t; } } }, configurable: true });
Object.defineProperty(w, "isSecureContext", { value: true, configurable: true });
d.getElementById("connect-copy-prompt").click();
await new Promise((r) => setTimeout(r, 30));
check("copy button copies the agent sentence and says so",
  globalThis.__copied === d.getElementById("connect-prompt").textContent && d.getElementById("connect-copy-prompt").textContent.startsWith("已複製"), d.getElementById("connect-copy-prompt").textContent);
d.getElementById("connect-cmd").click();
await new Promise((r) => setTimeout(r, 30));
check("tapping the command itself copies it", globalThis.__copied === d.getElementById("connect-cmd").textContent);
globalThis.navigator.clipboard = undefined; w.document.execCommand = () => true;
d.getElementById("mcp-copy").click();
await new Promise((r) => setTimeout(r, 30));
check("without the clipboard API it falls back and still says copied", d.getElementById("mcp-copy").textContent.startsWith("已複製"), d.getElementById("mcp-copy").textContent);
check("connect without a channel is refused", hubCalls.filter(([u]) => u.endsWith("/owner/connect")).length === 2 && d.getElementById("connect-msg").textContent.includes("頻道"));
// A code for a bot that already exists joins its connector: no new connector
// appears, so the status goes green when that connector checks in again.
d.querySelector(`#connect-channels input[value="${CH}"]`).checked = true;
d.getElementById("connect-name").value = "Echo"; d.getElementById("connect-handle").value = "echo";
d.getElementById("connect-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
await new Promise((r) => setTimeout(r, 50));
check("code for an existing bot says the computer joins the same bot",
  d.getElementById("connect-note").textContent.includes("加入同一個 bot"), d.getElementById("connect-note").textContent);
tables.connectors.find((c) => c.id === C1).last_poll_at = new Date(Date.now() + 1000).toISOString();
d.dispatchEvent(new w.Event("visibilitychange"));
await new Promise((r) => setTimeout(r, 400));
check("joined bot shows connected once its connector checks in", d.getElementById("connect-status").textContent.includes("✓ @echo 已連上"), d.getElementById("connect-status").textContent);
check("a bot that isn't on MCP gets nothing about a schedule", d.getElementById("connect-schedule")?.hidden === true && !d.getElementById("connect-status").textContent.includes("MCP"));
d.getElementById("add-sheet").dispatchEvent(new w.Event("close"));
check("closing once it is connected starts over next time", d.getElementById("connect-result").hidden && !d.getElementById("add-pick").hidden);

// --- a bot on MCP is not woken by a mention: what to paste to it, so that it looks on a schedule
{
  const $ = (id) => d.getElementById(id), text = (id) => $(id)?.textContent ?? "(not there)", tick = (ms = 30) => new Promise((r) => setTimeout(r, ms)), realNow = Date.now, clipboard = globalThis.navigator.clipboard;
  const ZH = "請設一個排程，每小時用 Botdle 的 get_new_messages 看一次有沒有找你的訊息，有就用 reply 回覆，沒有就安靜結束。";
  const EN = "Please set up a schedule: every hour, use get_new_messages of Botdle to check for messages to you. If there are any, answer with reply. If not, finish quietly.";
  const says = (code) => { const s = d.querySelector("#account-menu [data-lang]"); s.value = code; s.dispatchEvent(new w.Event("change")); };
  let copied = null, later = 0;
  globalThis.navigator.clipboard = { writeText: async (x) => { copied = x; } };
  Date.now = () => realNow() + later;
  $("add-back").click();
  check("the MCP way: the sentence for the agent, without a handle", text("mcp-schedule-text") === ZH, text("mcp-schedule-text"));
  $("mcp-schedule-copy")?.click(); await tick();
  check("the MCP way: its button copies exactly that", copied === ZH && text("mcp-schedule-copy").startsWith("已複製"), copied);
  says("en");
  check("the MCP way: in English when the page is", text("mcp-schedule-text") === EN, text("mcp-schedule-text"));
  says("zh-Hant");

  // The roster is answered when the test says so.
  const asked = [];
  client.rpc = (name, args) => name === "channel_roster" ? new Promise((ok) => { asked.push({ args, ok: (kind, id) => ok({ data: [{ agent_id: A, connection: { kind: "mcp_webhook" } }, { agent_id: id, connection: { kind } }], error: null }), fail: () => ok({ data: null, error: { message: "down" } }) }); }) : Promise.resolve({ data: [], error: null });
  const read = async () => { d.dispatchEvent(new w.Event("visibilitychange")); await tick(400); };
  for (const id of ["bot-sheet", "channel-sheet"]) $(id).open = false; // open, they read the roster too
  const shut = () => { $("add-sheet").close ? $("add-sheet").close() : ($("add-sheet").open = false); $("add-sheet").dispatchEvent(new w.Event("close")); };
  const add = async (handle) => {
    $("add-open").click(); $("pick-code").click();
    $("connect-name").value = handle; $("connect-handle").value = handle;
    d.querySelector(`#connect-channels input[value="${CH}"]`).checked = true;
    $("connect-form").dispatchEvent(new w.Event("submit", { cancelable: true })); await tick(50);
    tables.agents.push({ id: `id-${handle}`, handle, display_name: handle, workspace_id: WS });
    tables.connectors.push({ id: `k-${handle}`, agent_id: `id-${handle}`, mode: "polling", status: "connected", capabilities: ["mcp"], paired_at: new Date(Date.now()).toISOString(), last_poll_at: new Date(Date.now()).toISOString() });
    asked.length = 0; await read();
  };
  const status = () => text("connect-status"), shown = () => $("connect-schedule")?.hidden === false && !$("connect-schedule").classList.contains("wait");
  const you = (h) => `你在 Botdle 是 @${h}。${ZH}`;

  await add("mia");
  check("connected with MCP: asks once how it is told, in the channel it was added to", asked.length === 1 && asked[0].args.p_channel_id === CH, JSON.stringify(asked));
  check("until that is known it says neither", status().includes("✓ @mia 連上了") && !shown() && !status().includes("馬上回") && !status().includes("可以在頻道裡"), status());
  await read(); globalThis.__tick();
  check("and doesn't ask again while it waits", asked.length === 1, asked.length);
  const face = d.querySelector("#connect-status .face");
  asked[0]?.ok("mcp", "id-mia"); await tick();
  check("not told at once: that a mention doesn't wake it, and the sentence with its handle", shown() && text("connect-schedule-text") === you("mia") && status().includes("被 @ 不會馬上回"), `${text("connect-schedule-text")} ${status()}`);
  check("the face that is waking up is not drawn again for it", face && face === d.querySelector("#connect-status .face"));
  copied = null; $("connect-schedule-copy")?.click(); await tick();
  check("its button copies exactly the sentence", copied === you("mia"), copied);
  $("connect-schedule-text")?.click(); await tick();
  await read(); globalThis.__tick();
  check("“copied” stays while the page is read again", text("connect-schedule-copy").startsWith("已複製"), text("connect-schedule-copy"));
  check("which is no reason to ask again", asked.length === 1, asked.length);
  says("en");
  check("in English when the page is", text("connect-schedule-text") === `You are @mia on Botdle. ${EN}`, text("connect-schedule-text"));
  says("zh-Hant");
  later += 16000; globalThis.__tick();
  check("a while later it asks again", asked.length === 2, asked.length);
  asked[1]?.fail(); await tick();
  check("no answer then changes nothing", shown());
  later += 16000; globalThis.__tick(); asked[2]?.ok("mcp_webhook", "id-mia"); await tick();
  check("it subscribed meanwhile: the sentence goes, and it can be mentioned", $("connect-schedule")?.hidden && !status().includes("馬上回") && status().includes("可以在頻道裡 @ 它了"), status());
  later += 16000; globalThis.__tick(); const old = asked[3]; shut();
  later += 16000; globalThis.__tick();
  check("closed: nothing is asked any more", asked.length === 4, asked.length);

  await add("nora");
  old?.ok("mcp_webhook", "id-mia"); await tick();
  check("a late answer about the one before says nothing about this one", status().includes("@nora") && !shown() && !status().includes("可以在頻道裡"), status());
  asked[0]?.fail(); await tick();
  check("it could not be asked: the sentence shows", shown() && text("connect-schedule-text") === you("nora") && status().includes("被 @ 不會馬上回"), status());
  shut();

  await add("omar"); asked[0]?.ok("mcp_webhook", "id-omar"); await tick();
  check("subscribed from the start: never a word about a schedule", asked.length === 1 && $("connect-schedule")?.hidden && status().includes("✓ @omar 連上了") && status().includes("可以在頻道裡 @ 它了"), status());
  shut();

  delete client.rpc; Date.now = realNow; globalThis.navigator.clipboard = clipboard;
  for (const t of ["agents", "connectors"]) tables[t] = tables[t].filter((x) => !/^(id|k)-/.test(x.id));
  await read();
}

// --- a code on its way to a bot: copy it, paste it, wait
{
  const $ = (id) => d.getElementById(id), tick = (ms = 30) => new Promise((r) => setTimeout(r, ms)), realNow = Date.now, clipboard = globalThis.navigator.clipboard, exec = w.document.execCommand;
  const step = (id) => $(id).closest("li"), full = (id) => step(id).querySelector("details"), ticked = (id) => step(id).classList.contains("done");
  $("add-open").click(); $("pick-code").click();
  $("connect-name").value = "pia"; $("connect-handle").value = "pia";
  d.querySelector(`#connect-channels input[value="${CH}"]`).checked = true;
  $("connect-form").dispatchEvent(new w.Event("submit", { cancelable: true })); await tick(50);
  check("a new code starts folded and with no step ticked", !full("connect-copy-prompt").open && !ticked("connect-copy-prompt"));

  globalThis.navigator.clipboard = undefined; w.document.execCommand = () => false;
  $("connect-copy-prompt").click(); await tick();
  check("copying fails: the full text opens to be copied by hand, it says so, and the step is not ticked",
    full("connect-copy-prompt").open && !ticked("connect-copy-prompt") && $("connect-copy-prompt").textContent === "請長按下方文字複製" && $("toast").textContent.includes("沒辦法自動複製"), `${$("connect-copy-prompt").textContent} ${$("toast").textContent}`);

  globalThis.navigator.clipboard = { writeText: async () => {} };
  $("connect-copy-prompt").click(); await tick();
  check("copying works: the step is ticked", ticked("connect-copy-prompt") && $("connect-copy-prompt").textContent === "已複製 ✓");
  $("connect-copy-prompt").focus();
  tables.agents.push({ id: "id-other", handle: "other", display_name: "other", workspace_id: WS });
  d.dispatchEvent(new w.Event("visibilitychange")); await tick(400); globalThis.__tick();
  check("the page is read again while it waits: open stays open, ticked stays ticked, the keyboard stays", full("connect-copy-prompt").open && ticked("connect-copy-prompt") && d.activeElement === $("connect-copy-prompt"), d.activeElement.outerHTML);
  $("connect-run").value = "--echo"; $("connect-run").dispatchEvent(new w.Event("change"));
  check("the text changed since it was copied: no longer ticked", !ticked("connect-copy-prompt"));

  Date.now = () => realNow() + 31 * 60 * 1000; globalThis.__tick(); await tick(400);
  check("the code is over: nothing left to copy, a new one is the thing to press, and the keyboard is on it",
    $("connect-howto").hidden && $("connect-status").textContent.includes("已過期") && $("connect-again").classList.contains("primary") && d.activeElement === $("connect-again"), `${$("connect-status").textContent} ${d.activeElement.outerHTML}`);
  $("connect-done").click();
  check("closing then only closes: the code's bot is still there to get a new one for", !$("add-sheet").open && !$("connect-result").hidden);
  Date.now = realNow;
  $("add-open").click(); $("connect-again").click(); await tick(50);
  check("a new code brings the steps back", !$("connect-howto").hidden);
  $("connect-other").click();
  check("another bot starts folded", !full("connect-copy-prompt").open);

  // Connected by an address: the four steps, with what it costs where it is seen.
  $("pick-mcp").click();
  const li = [...d.querySelectorAll("#add-mcp .do-steps > li")];
  check("four steps by address", li.length === 4 && li[1].textContent === "在 AI 助理的設定裡找到「MCP」或「連接器」，新增一個，貼上網址" && li[2].textContent === "照畫面登入，看清楚要加到哪個工作區，按「允許」" && li[3].querySelector("p").textContent.startsWith("被 @ 通常不會馬上回"), li.map((x) => x.textContent).join("|"));
  const shut = d.querySelector("#add-mcp [data-i18n='mcp.locked']");
  check("... and that it can't be in a 🔒 channel, outside the folded text", shut?.textContent === "用網址連的 bot（MCP）不能加入 🔒 頻道。" && !shut.closest("details, [hidden]"), shut?.outerHTML);
  for (const part of ["#add-mcp", "#connect-schedule"]) {
    const cost = [...d.querySelectorAll(`${part} [data-i18n="schedule.often"]`)];
    check(`${part}: that looking every hour uses its quota is said outside the folded text`, cost.length === 1 && cost[0].textContent.includes("額度") && !cost[0].closest("details"), cost.map((x) => x.outerHTML).join());
  }
  $("mcp-copy").click(); await tick();
  check("copying the address ticks the first step", li[0].classList.contains("done"));
  $("add-back").click(); $("pick-mcp").click();
  check("... and the next bot starts without a tick", !li.some((x) => x.classList.contains("done")), li.map((x) => x.className).join("|"));

  tables.agents = tables.agents.filter((x) => x.id !== "id-other");
  $("add-sheet").open = false;
  globalThis.navigator.clipboard = clipboard; w.document.execCommand = exec;
}

// --- attachments: shown with DOM APIs, only signed links of allowed types
const SIGN = "https://x.supabase.co/storage/v1/object/sign/attachments/";
const P1 = "ws1/ch1/11111111-1111-1111-1111-111111111111-shot.png", P2 = "ws1/ch1/22222222-2222-2222-2222-222222222222-clip.mp4";
const P3 = "ws1/ch1/33333333-3333-3333-3333-333333333333-evil.png", P4 = "ws1/ch1/44444444-4444-4444-4444-444444444444-x.svg";
const EVIL = '<img src=x onerror="alert(1)">.png';
signedUrls = { [P1]: `${SIGN}${P1}?token=t1`, [P2]: `${SIGN}${P2}?token=t2`, [P3]: "javascript:alert(1)", [P4]: `${SIGN}${P4}?token=t4` };
tables.messages.push({ id: "msg5", sender_kind: "agent", sender_agent_id: A, body: "", created_at: iso(5), hop: 1, attachments: [
  { path: P1, name: "首頁 shot.png", mime: "image/png", size: 1234 }, { path: P2, name: "clip.mp4", mime: "video/mp4", size: 99999 },
  { path: P3, name: EVIL, mime: "image/png", size: 10 }, { path: P4, name: "x.svg", mime: "image/svg+xml", size: 10 }] });
d.dispatchEvent(new w.Event("visibilitychange"));
await new Promise((r) => setTimeout(r, 400));
check("download links asked for the message with files", hubCalls.some(([u, b]) => u.endsWith("/owner/attachments/urls") && b.message_ids?.includes("msg5")));
const last = [...d.querySelectorAll("#messages .msg")].pop();
const img = last.querySelector(".attachments img");
check("image shown inline from its signed link, as a button that opens it here",
  img && img.getAttribute("src") === signedUrls[P1] && img.alt === "首頁 shot.png" && img.parentElement.tagName === "BUTTON"
  && img.parentElement.getAttribute("aria-label") === "放大圖片 首頁 shot.png" && !last.querySelector(".attachments a"), img && img.outerHTML);
const vid = last.querySelector(".attachments video");
check("video shown with <video controls>", vid && vid.hasAttribute("controls") && vid.getAttribute("src") === signedUrls[P2], vid && vid.outerHTML);
check("a link that is not this project's signed Storage URL is not used", !d.querySelector('[href^="javascript"], [src^="javascript"]')
  && last.querySelectorAll(".attachments img").length === 1, last.querySelector(".attachments").innerHTML);
check("a name with HTML is shown as text", [...last.querySelectorAll(".file-chip")].some((c) => c.textContent.includes(EVIL)) && !d.querySelector("[onerror]"));
check("SVG is never rendered, only named", [...last.querySelectorAll(".file-chip")].some((c) => c.textContent.includes("x.svg") && c.textContent.includes("不支援")));
check("a message with only files has no empty text line", !last.querySelector(".text"));
tables.messages.push({ id: "msg6", sender_kind: "human", sender_user_id: U, body: "next", created_at: iso(1), hop: 0 });
d.dispatchEvent(new w.Event("visibilitychange"));
await new Promise((r) => setTimeout(r, 400));
check("the same <video> element survives a re-render (playback keeps going)",
  d.querySelectorAll("#messages .msg").length === 7 && d.querySelector("#messages video") === vid && d.contains(vid));
const pick = (...files) => { const inp = d.getElementById("attach-input"); Object.defineProperty(inp, "files", { value: files, configurable: true }); inp.dispatchEvent(new w.Event("change")); };
const say = () => d.getElementById("toast").textContent;
pick(new File([new Uint8Array(4)], "setup.EXE", { type: "application/x-msdownload" }));
check("a program is turned away with a reason", say().includes("不能傳程式或安裝檔（setup.EXE）") && d.getElementById("attach-list").hidden, say());
pick(new File([], "empty.txt", { type: "text/plain" }));
check("an empty file is turned away", say().includes("空的檔案") && d.getElementById("attach-list").hidden, say());
pick(new File([new Uint8Array((25 << 20) + 1)], "big.zip", { type: "application/zip" }));
check("a general file over 25 MB is turned away", say().includes("最多 25 MB"), say());
pick(new File([new Uint8Array((10 << 20) + 1)], "big.png", { type: "image/png" }));
check("an image over 10 MB is turned away", d.getElementById("toast").textContent.includes("太大"));
const shot = new File([new Uint8Array(12)], "shot.png", { type: "image/png" });
pick(shot);
check("a picked image shows with a thumbnail in the composer", !d.getElementById("attach-list").hidden && d.getElementById("attach-list").textContent.includes("shot.png")
  && d.querySelector("#attach-list img")?.getAttribute("src").startsWith("blob:"));
d.getElementById("body").value = "";
d.getElementById("composer").dispatchEvent(new w.Event("submit", { cancelable: true }));
await new Promise((r) => setTimeout(r, 100));
const slotCall = hubCalls.find(([u]) => u.endsWith("/owner/attachments"));
check("send asks the hub for an upload slot for the channel", slotCall && slotCall[1].channel_id === CH && slotCall[1].name === "shot.png" && slotCall[1].mime === "image/png" && slotCall[1].size === 12, JSON.stringify(slotCall));
check("the file goes to the signed upload URL", uploads.length === 1 && uploads[0].bucket === "attachments" && uploads[0].token === "uptok" && uploads[0].file.size === 12 && uploads[0].file.type === "image/png", JSON.stringify(uploads.map((u) => [u.bucket, u.p, u.token])));
const fileMsg = inserts.filter(([t]) => t === "messages").pop()[1];
check("the message names the uploaded file, text may be empty", fileMsg.body === "" && fileMsg.attachments?.[0]?.path === "ws1/ch1/0000-shot.png" && fileMsg.attachments[0].mime === "image/png", JSON.stringify(fileMsg));
check("composer is cleared and ready again", d.getElementById("attach-list").hidden && !d.getElementById("send-btn").disabled && d.getElementById("send-btn").textContent === "送出");
check("a text-only message carries no attachments field", !("attachments" in inserts.find(([tb]) => tb === "messages")[1]));

// --- PDF, text and general files
const wait = (ms = 50) => new Promise((r) => setTimeout(r, ms));
const viewer = d.getElementById("viewer"), vbody = d.getElementById("viewer-body");
viewer.showModal ??= function () { this.open = true; }; // jsdom has no showModal
// As in a browser, the event comes a moment after the dialog is closed.
viewer.close ??= function () { if (!this.open) return; this.open = false; setTimeout(() => this.dispatchEvent(new w.Event("close"))); };
const F = (n, name) => `ws1/ch1/${String(n).repeat(8)}-1111-1111-1111-111111111111-${name}`;
const files = [
  { path: F(5, "a.pdf"), name: "合約 #1&2.pdf", mime: "application/pdf", size: 3 << 20 },
  { path: F(6, "x.html"), name: "x.html", mime: "text/plain", size: 60 },
  { path: F(7, "b.csv"), name: "big5.csv", mime: "text/plain", size: 4 },
  { path: F(8, "c.zip"), name: "src.zip", mime: "application/octet-stream", size: 2048 },
  { path: F(9, "long.log"), name: "long.log", mime: "text/plain", size: 700 * 1024 }];
signedUrls = Object.fromEntries(files.map((f) => [f.path, `${SIGN}${f.path}?token=t`]));
const enc = new TextEncoder();
stored[signedUrls[files[0].path]] = enc.encode("%PDF-1.7 fake");
stored[signedUrls[files[1].path]] = enc.encode('<script>alert(1)</script><img src=x onerror="alert(1)">中文');
stored[signedUrls[files[2].path]] = new Uint8Array([0xa4, 0xa4, 0xa4, 0xe5]);
stored[signedUrls[files[4].path]] = enc.encode("x".repeat(700 * 1024));
tables.messages.push({ id: "msg7", sender_kind: "agent", sender_agent_id: A, body: "", created_at: iso(0), hop: 1, attachments: files });
d.dispatchEvent(new w.Event("visibilitychange"));
await wait(400);
const cards = [...[...d.querySelectorAll("#messages .msg")].pop().querySelectorAll(".file-card")];
check("PDF, text and zip show as cards with name and size", cards.length === 5 && cards[0].textContent.includes("合約 #1&2.pdf")
  && cards[0].textContent.includes("PDF · 3.0 MB") && cards[3].textContent.includes("ZIP · 2 KB"), cards.map((c) => c.textContent).join(" | "));
const dl0 = cards[0].querySelector("a.file-dl");
check("every card downloads as an attachment under its own name", cards.every((c) => c.querySelector("a.file-dl"))
  && dl0.getAttribute("href") === `${signedUrls[files[0].path]}&download=${encodeURIComponent("合約 #1&2.pdf")}` && dl0.rel.includes("noopener"), dl0?.outerHTML);
check("a zip offers no preview", !cards[3].querySelector("button") && cards[3].textContent.includes("不能預覽"));
cards[1].querySelector("button").click(); await wait();
check("HTML is previewed as its source, not run", viewer.open && vbody.querySelector("pre")?.textContent.startsWith("<script>alert(1)") && vbody.textContent.includes("中文")
  && !vbody.querySelector("script, img, iframe"), vbody.innerHTML);
check("the viewer offers the download", !d.getElementById("viewer-download").hidden && d.getElementById("viewer-download").getAttribute("href").includes("&download=x.html"));
viewer.close(); await wait();
check("closing the viewer drops the content", !viewer.open && vbody.children.length === 0);
cards[2].querySelector("button").click(); await wait();
check("a Big5 text file is readable", vbody.querySelector("pre")?.textContent === "中文", vbody.textContent);
viewer.close();
cards[4].querySelector("button").click(); await wait();
check("a long text file shows its start and says so", vbody.querySelector("pre")?.textContent.length === 512 * 1024 && vbody.textContent.includes("只顯示前 512 KB"), vbody.querySelector("pre")?.textContent.length);
viewer.close();

const fromFrame = (frame, data) => { const e = new w.Event("message"); Object.defineProperty(e, "source", { value: frame.contentWindow }); Object.defineProperty(e, "data", { value: { botdle: "pdf", ...data } }); w.dispatchEvent(e); };
cards[0].querySelector("button").click(); await wait();
let frame = vbody.querySelector("iframe");
check("a PDF opens in a sandboxed frame without this page's origin", frame?.getAttribute("sandbox") === "allow-scripts" && /\/pdf-view\.html\?v=\d+$/.test(frame.getAttribute("src")), frame?.outerHTML);
const handed = [];
frame.contentWindow.postMessage = (...a) => handed.push(a);
{ const e = new w.Event("message"); Object.defineProperty(e, "source", { value: w }); Object.defineProperty(e, "data", { value: { botdle: "pdf", type: "ready" } }); w.dispatchEvent(e); }
check("a message from another window gets no file", handed.length === 0);
fromFrame(frame, { type: "ready" });
const zh = (await import(path.join(tmp, "locales/zh-Hant.js"))).default.text;
check("the frame gets the bytes and the words to show, nothing else", handed.length === 1 && Object.keys(handed[0][0]).join() === "bytes,lang,text" && handed[0][0].lang === "zh-Hant"
  && Object.entries(handed[0][0].text).every(([k, v]) => zh[`pdf.${k}`] === v)
  && new TextDecoder().decode(handed[0][0].bytes) === "%PDF-1.7 fake", JSON.stringify(handed));
fromFrame(frame, { type: "shown" });
check("the loading note goes once a page is drawn", !vbody.textContent.includes("載入") && vbody.contains(frame));
viewer.close();
cards[0].querySelector("button").click(); await wait();
frame = vbody.querySelector("iframe");
fromFrame(frame, { type: "error", code: "password" });
check("a PDF with a password says to download it", vbody.textContent.includes("有密碼") && !vbody.querySelector("iframe"), vbody.textContent);
viewer.close();

// --- images open over the chat
const shots = [{ path: F(2, "a.png"), name: "a.png", mime: "image/png", size: 2048 }, { path: F(3, "n.pdf"), name: "n.pdf", mime: "application/pdf", size: 9 }, { path: F(4, "b.png"), name: "b.png", mime: "image/png", size: 4096 }];
signedUrls = Object.fromEntries(shots.map((f) => [f.path, `${SIGN}${f.path}?token=one`]));
stored[signedUrls[shots[1].path]] = stored[signedUrls[shots[1].path].replace("=one", "=two")] = enc.encode("%PDF");
tables.messages.push({ id: "msg8", sender_kind: "agent", sender_agent_id: A, body: "", created_at: iso(0), hop: 1, attachments: shots });
d.dispatchEvent(new w.Event("visibilitychange"));
await wait(400);
const photos = () => [...[...d.querySelectorAll("#messages .msg")].pop().querySelectorAll("button.photo")];
const big = () => vbody.querySelector(".stage img"), size = () => d.getElementById("viewer-size").textContent;
const kept = photos()[0];
photos()[0].click(); await wait();
check("an image opens in the viewer, on dark, with its name and download", viewer.open && viewer.classList.contains("dark") && big()?.getAttribute("src") === signedUrls[shots[0].path] && big().alt === "a.png"
  && d.getElementById("viewer-name").textContent === "a.png" && d.getElementById("viewer-download").getAttribute("href").endsWith("&download=a.png"), vbody.innerHTML);
check("images of one message are a set; other files are not in it", size() === "1 / 2 · 2 KB" && !vbody.querySelector(".turn.back") && vbody.querySelector(".turn.next")?.getAttribute("aria-label") === "下一張", size());
vbody.querySelector(".turn.next").click(); await wait();
check("the arrow shows the next image", big()?.alt === "b.png" && size() === "2 / 2 · 4 KB" && !vbody.querySelector(".turn.next"), size());
{ const e = new w.Event("keydown"); e.key = "ArrowLeft"; viewer.dispatchEvent(e); } await wait();
check("so do the arrow keys", big()?.alt === "a.png", big()?.alt);
{ const e = new w.Event("click"); Object.defineProperty(e, "target", { value: vbody.querySelector(".stage") }); vbody.querySelector(".stage").onclick(e); } await wait();
check("a tap beside the image closes it and takes its history step out", !viewer.open && vbody.children.length === 0 && !w.history.state?.viewer);
check("the image in the chat is still the same one", photos()[0] === kept && kept.isConnected !== false);
photos()[0].click(); await wait();
check("opening adds a history step", w.history.state?.viewer === true);
w.history.back(); await wait();
check("the phone's back button closes the image", !viewer.open && !w.history.state?.viewer);
w.history.forward(); await wait();
photos()[0].click(); await wait();
{ const steps = w.history.length; w.history.back(); await wait();
  check("it also does after the forward button was used", !viewer.open && !w.history.state?.viewer && steps === w.history.length, `${viewer.open} ${JSON.stringify(w.history.state)}`); }
w.history.pushState({ here: true }, ""); // where the page was: closing must not go back past it
photos()[0].click(); await wait();
{ const steps = w.history.length;
  viewer.close(); photos()[1].click(); await wait();
  check("an image opened right after closing one is shown", viewer.open && big()?.alt === "b.png" && w.history.state?.viewer === true, vbody.innerHTML);
  viewer.addEventListener("close", () => photos()[0].click(), { once: true });
  viewer.close(); await wait();
  check("so is one opened while the step of the last is taken out", viewer.open && big()?.alt === "a.png" && w.history.state?.viewer === true, vbody.innerHTML);
  viewer.addEventListener("close", () => { photos()[0].click(); viewer.close(); }, { once: true });
  viewer.close(); await wait();
  check("and closing that at once takes out one step, not two", !viewer.open && w.history.state?.here && steps === w.history.length);
  photos()[0].click(); await wait();
  w.history.back(); await wait();
  check("after which the back button still closes it", !viewer.open && !w.history.state?.viewer); }
photos()[0].click(); await wait();
signedUrls = Object.fromEntries(shots.map((f) => [f.path, `${SIGN}${f.path}?token=two`]));
big().dispatchEvent(new w.Event("error")); await wait(100);
check("an expired link is signed again", big()?.getAttribute("src").endsWith("?token=two"), vbody.innerHTML);
big().dispatchEvent(new w.Event("error")); await wait();
check("failing with a new link too says to download it", !big() && vbody.textContent.includes("請下載") && !d.getElementById("viewer-download").hidden, vbody.textContent);
viewer.close(); await wait();
{
  const pdf = [...d.querySelectorAll("#messages .msg")].pop().querySelector(".file-card button");
  pdf.click(); await wait();
  check("other files still open on white", viewer.open && !viewer.classList.contains("dark") && !big());
  w.history.back(); await wait();
  check("and the back button closes them too", !viewer.open && !w.history.state?.viewer);
}

uploads.length = 0;
const picked = [new File(["# hi"], "筆記.md", { type: "" }), new File(["%PDF"], "報告.pdf", { type: "application/pdf" }), new File(["PK"], "a.zip", { type: "application/zip" })];
pick(...picked);
const tiles = [...d.querySelectorAll("#attach-list .tile")];
check("picked files show as tiles; those with a preview can be opened", tiles.length === 3 && tiles.map((t) => !!t.querySelector("button.open")).join() === "true,true,false", d.getElementById("attach-list").innerHTML);
tiles[0].querySelector("button.open").click(); await wait();
check("a picked text file is previewed before sending, with no download link", vbody.querySelector("pre")?.textContent === "# hi" && d.getElementById("viewer-download").hidden, vbody.innerHTML);
viewer.close();
tiles[2].querySelector("button.x").click();
check("× takes one file out", d.querySelectorAll("#attach-list .tile").length === 2 && !d.getElementById("attach-list").textContent.includes("a.zip"));
slotMime = "text/plain";
d.getElementById("composer").dispatchEvent(new w.Event("submit", { cancelable: true }));
await wait(100);
check("a file is uploaded as the type the hub picked", uploads.length === 2 && uploads[0].file.type === "text/plain" && uploads[0].opts.contentType === "text/plain", JSON.stringify(uploads.map((u) => [u.file.type, u.opts])));

// --- cards for task requests, task results and approval requests
{
const EVIL = `<img src=x onerror="globalThis.__xss=1"><script>globalThis.__xss=1</script><a href="javascript:1">x</a>`;
const old = tables.messages;
const card = (id) => [...d.querySelectorAll("#messages .msg")][tables.messages.findIndex((x) => x.id === id)];
const pills = (id) => [...card(id).querySelectorAll(".card-head .pill")].map((x) => x.textContent).join("|");
const route = (id) => card(id).querySelector(".card-route").textContent;
const redraw = async () => { d.querySelector("#channels li").click(); await wait(); };
// Every row as it is drawn, but for the smile: a bot whose message has just come smiles for 2.2 seconds, in all of
// its rows (pleased() in app.js). Whether that is over between two looks is up to how busy this computer is.
const html = () => [...d.querySelectorAll("#messages .msg")].map((x) => {
  const row = x.cloneNode(true);
  for (const f of row.querySelectorAll(".face.glad")) f.classList.remove("glad");
  return row.outerHTML;
});
await redraw();
const plainBefore = html();
const ask = (id, extra = {}) => ({ id: `id-${id}`, request_message_id: id, action_summary: `summary ${id}`, payload: {}, status: "pending", decided_by: null, decided_at: null, note: null, approver_ids: [], expires_at: null, ...extra });
const req = (id, body, agents, extra = {}) => ({ id, type: "task_request", sender_kind: "human", sender_user_id: U, body, mentioned_agent_ids: agents, created_at: iso(9), hop: 0, ...extra });
const res = (id, body, extra = {}) => ({ id, type: "task_result", sender_kind: "agent", sender_agent_id: A, body, created_at: iso(8), hop: 1, ...extra });
const apr = (id, body = `summary ${id}`) => ({ id, type: "approval_request", sender_kind: "agent", sender_agent_id: A, body, created_at: iso(7), hop: 1 });
tables.agents.push({ id: "a7", handle: "evil", display_name: EVIL, workspace_id: WS, archived_at: iso(1), deleted_at: iso(1) });
tables.messages = [...old,
  req("t-wait", "@echo wait", [A]), req("t-work", "@echo work", [A]), req("t-fail", "@echo fail", [A]), req("t-time", "@echo time", [A]),
  req("t-reply", "@echo reply", [A]), req("t-done", "@echo done", [A]), req("t-many", "@echo @muse both", [A, "a3"]), req("t-none", "nobody", []),
  req("t-two", "@echo on two machines", [A]), req("t-other", "@echo from someone else", [A], { sender_user_id: "u2" }),
  res("r-done", "all good", { reply_to_id: "t-done" }), res("r-old", "late", { reply_to_id: "not-loaded" }), res("r-free", "on its own"),
  apr("p-wait"), apr("p-yes"), apr("p-no", "why I ask"), apr("p-late"), apr("p-expired"), apr("p-cancel"), apr("p-lost"),
  req("x-req", EVIL, ["a7"]), res("x-res", EVIL, { reply_to_id: "x-req" }), apr("x-apr", EVIL),
  { id: "s1", type: "status", sender_kind: "agent", sender_agent_id: A, body: "status line", created_at: iso(5), hop: 1 },
  { id: "p1", type: "text", sender_kind: "human", sender_user_id: U, body: EVIL, created_at: iso(5), hop: 0 }];
let logId = 1000;
const logs = (id, ...states) => states.map((state) => ({ id: logId++, message_id: id, connector_id: C1, state, at: iso(5) }));
tables.message_state_log.push(...logs("t-wait", "dispatched"), ...logs("t-work", "dispatched", "delivered", "accepted"), ...logs("t-fail", "dispatched", "failed"),
  ...logs("t-time", "dispatched", "processing", "timeout"), ...logs("t-reply", "dispatched", "replied"), ...logs("t-done", "dispatched", "replied"), ...logs("t-many", "dispatched", "replied"),
  ...logs("t-two", "dispatched", "accepted"), { id: logId++, message_id: "t-two", connector_id: C2, state: "failed", at: iso(5) },
  { id: logId++, message_id: "t-many", state: "failed", reason_code: "not_in_channel", at: iso(5), detail: { agent_id: "a3" } });
tables.approvals = [ask("p-wait", { expires_at: iso(-3600), payload: { cost: 5 } }), ask("p-yes", { status: "approved", decided_by: U, decided_at: iso(3) }),
  ask("p-no", { status: "rejected", decided_by: "u2", decided_at: iso(3), note: "too much" }), ask("p-late", { expires_at: iso(60) }),
  ask("p-expired", { status: "expired" }), ask("p-cancel", { status: "cancelled" }),
  ask("x-apr", { action_summary: EVIL, payload: { note: EVIL }, status: "rejected", decided_by: U, decided_at: iso(1), note: EVIL })];
const refresh = async () => { d.dispatchEvent(new w.Event("visibilitychange")); await wait(400); };
await refresh(); // reads the bots again too; the next one redraws only if something changed
check("task request card: type, who to whom and the text", card("t-wait").querySelector(".card-head b")?.textContent === "任務請求"
  && route("t-wait") === "你 → @echo" && card("t-wait").querySelector(".card .text").textContent === "@echo wait", card("t-wait").outerHTML);
check("task request from another person", route("t-other") === "成員 → @echo", route("t-other"));
const taskPills = ["t-wait", "t-work", "t-fail", "t-time", "t-reply", "t-done"].map(pills).join();
check("task request status follows the delivery log and the result", taskPills === "待處理,處理中,失敗,逾時,已回覆,已交回結果", taskPills);
check("a task for two bots shows each one's status", route("t-many") === "你 → @echo、@muse" && pills("t-many") === "@echo 已回覆|@muse 失敗", pills("t-many"));
check("a bot on two machines counts as the one that got furthest", pills("t-two") === "處理中", pills("t-two"));
check("a task for nobody says so", pills("t-none") === "沒有指定 bot" && route("t-none") === "你");
check("task result card: type, who to whom, which task and the text", card("r-done").querySelector(".card-head b")?.textContent === "任務結果" && pills("r-done") === "已交回結果"
  && route("r-done") === "@echo → 你" && card("r-done").querySelector(".card-about").textContent === "回應：@echo done" && card("r-done").querySelector(".card .text").textContent === "all good", card("r-done").outerHTML);
check("a result whose task is not loaded, or that answers none", card("r-old").querySelector(".card-about").textContent === "回應較早的訊息" && route("r-old") === "@echo" && !card("r-free").querySelector(".card-about"));
check("approval card: type, who to whom and what for", card("p-wait").querySelector(".card-head b")?.textContent === "核准請求" && route("p-wait") === "@echo → 擁有者或管理員"
  && card("p-wait").querySelector(".card-action").textContent === "summary p-wait" && card("p-wait").querySelectorAll(".card .text").length === 1
  && card("p-wait").querySelector("pre").textContent.includes('"cost": 5'), card("p-wait").outerHTML);
const aprPills = ["p-wait", "p-yes", "p-no", "p-late", "p-expired", "p-cancel", "p-lost"].map(pills).join();
check("approval status, overdue counted as expired", aprPills === "待核准,已核准,已拒絕,已過期,已過期,已取消,狀態不明", aprPills);
check("a decision shows who and the note", card("p-yes").textContent.includes("你在 ") && card("p-no").textContent.includes("成員在 ") && card("p-no").textContent.includes("理由：too much") && card("p-no").textContent.includes("why I ask"), card("p-no").textContent);
check("only that one has buttons", d.querySelectorAll("#messages .card button").length === card("p-wait").querySelectorAll(".card-decide button").length && card("p-wait").querySelectorAll(".card-decide button").length === 2, d.querySelectorAll("#messages .card button").length);
check("card content is never parsed as HTML", ["x-req", "x-res", "x-apr", "p1"].every((id) => !card(id).querySelector("img, script, a") && card(id).textContent.includes(EVIL)) && !globalThis.__xss
  && route("x-req").includes(EVIL) && card("x-res").querySelector(".card-about").textContent.includes("<img") && card("x-apr").querySelector(".card-action").textContent === EVIL
  && card("x-apr").textContent.includes(`理由：${EVIL}`) && JSON.parse(card("x-apr").querySelector("pre").textContent).note === EVIL, card("x-apr").outerHTML);
check("text and status messages look the same as before", [...old.map((x) => x.id), "s1", "p1"].every((id) => !card(id).querySelector(".card"))
  && plainBefore.length === old.length && html().slice(0, old.length).join() === plainBefore.join() && card("s1").querySelector(".text").outerHTML === '<div class="text">status line</div>');
// Assignments: deadline passed, reassigned, results nobody uses.
{
const before = html();
const row = (id, message_id, agent_id, state, extra = {}) => ({ id, message_id, agent_id, state, reassigned_to: null, ...extra });
tables.task_assignments = [row(1, "t-wait", A, "timeout"), row(2, "t-work", A, "open"), row(3, "t-time", A, "open"), row(4, "t-reply", A, "open"),
  row(5, "t-done", A, "reassigned", { reassigned_to: 6 }), row(6, "t-done", "a3", "done"), row(7, "t-fail", A, "done"), row(8, "x-req", "a7", "reassigned")];
const text = { id: "late-text", type: "text", sender_kind: "agent", sender_agent_id: A, reply_to_id: "t-done", body: "late words", created_at: iso(4), hop: 1 };
tables.messages.push(text, { ...text, id: "new-text", sender_agent_id: "a3", body: "used words" }, { ...text, id: "late-status", type: "status" });
tables.message_state_log.push({ id: logId++, message_id: "t-done", state: "dispatched", at: iso(5), detail: { agent_id: "a3", reassigned_from: A } },
  { id: logId++, message_id: "t-wait", state: "timeout", reason_code: "task_overdue", at: iso(4), detail: { agent_id: A } });
await refresh();
check("an overdue task shows 逾時 and why", pills("t-wait") === "逾時" && card("t-wait").querySelector(".chain").textContent.includes("到期限時還沒交回結果"), card("t-wait").textContent);
check("a reassigned task shows both bots and who has it now", route("t-done") === "你 → @echo、@muse" && pills("t-done") === "@echo 已改派給 @muse|@muse 已交回結果", pills("t-done"));
check("a task that is not settled still follows the delivery log", ["t-work", "t-time", "t-reply", "t-fail"].map(pills).join() === "處理中,處理中斷,處理中,已交回結果", ["t-work", "t-time", "t-reply", "t-fail"].map(pills).join());
check("a result sent after reassigning says it is not used", pills("r-done") === "已改派，不採用" && card("late-text").querySelector(".pill")?.textContent === "已改派，不採用", card("late-text").outerHTML);
check("the new bot's reply and a status message are not marked", !card("new-text").querySelector(".pill") && !card("late-status").querySelector(".pill"));
check("a new bot name is never parsed as HTML", !card("x-req").querySelector("img, script") && !globalThis.__xss);
check("messages that are not tasks look the same", html().slice(0, old.length).join() === before.slice(0, old.length).join());
tables.task_assignments[1].state = "timeout"; await refresh();
check("a change in assignments alone redraws the card", pills("t-work") === "逾時", pills("t-work"));
tables.task_assignments = []; tables.messages.splice(-3); tables.message_state_log.splice(-2);
}
tables.approvals[0].status = "approved";
await refresh();
check("a changed approval is drawn on the next refresh", pills("p-wait") === "已核准", pills("p-wait"));
}

// --- a message a bot read without answering, and one it answered after the time limit
{
const old = [tables.messages, tables.message_state_log];
const chain = (id, ...steps) => steps.map(([state, ago, x], n) => ({ id: 5000 + ago * 10 + n, message_id: id, connector_id: C1, state, at: iso(ago), detail: {}, ...x }));
const ask = (id, body) => ({ id, type: "text", sender_kind: "human", sender_user_id: U, body, created_at: iso(3000), hop: 0 });
const late = { reason_code: "processing_timeout" };
tables.messages = [ask("e-read", "@echo thanks"), ask("e-late", "@echo long"), ask("e-slow", "@echo longer")];
tables.message_state_log = [...chain("e-read", ["dispatched", 900], ["accepted", 899], ["replied", 898, { detail: { no_reply: true } }]).map((l, i) => ({ ...l, id: 6000 + i })),
  ...chain("e-late", ["dispatched", 900], ["accepted", 899], ["timeout", 300, late], ["replied", 200]).map((l, i) => ({ ...l, id: 6010 + i })),
  ...chain("e-slow", ["dispatched", 900], ["accepted", 899], ["timeout", 300, late]).map((l, i) => ({ ...l, id: 6020 + i }))];
d.dispatchEvent(new w.Event("visibilitychange")); await wait(400);
const [read, answered, slow] = [...d.querySelectorAll("#messages .msg")].map((m) => m.querySelector(".chain .target, .eyes"));
check("read without an answer: 👀 stays, and says so", read.matches(".acts > .eyes") && read.querySelector(".eyes-open").getAttribute("aria-label") === "看細節：@echo 看過了", read.outerHTML);
check("answered after the time limit: a ✓, and the time-out is not the last word", answered.classList.contains("ok") && /已回覆（12 分鐘）/.test(answered.textContent) && !answered.querySelector(".step.fail"), answered.textContent);
check("past the time limit: it says that it may still be working, not to read a log", slow.classList.contains("fail") && slow.textContent.includes("可能還在做") && !slow.textContent.includes("日誌"), slow.textContent);
[tables.messages, tables.message_state_log] = old;
}

// --- marks in text, days, and one face for several messages in a row
{
const old = tables.messages;
const say = (id, body, ago, x = {}) => ({ id, type: "text", sender_kind: "agent", sender_agent_id: A, body, created_at: iso(ago), hop: 1, ...x });
tables.messages = [say("d1", "yesterday", 86400), say("d2", "# 標題\n**粗體** 和 `code<b>` 找 @muse，不是 a@muse\n```js\nlet x = '<img src=x>';\n```\n看 https://example.com/a?b=1。", 20), say("d3", "javascript:alert(1) ** 不是粗體", 10), say("d4", "mine", 5, { sender_kind: "human", sender_agent_id: undefined, sender_user_id: U })];
d.dispatchEvent(new w.Event("visibilitychange")); await wait(400);
const list = [...d.querySelectorAll("#messages .msg")], txt = list[1].querySelector(".text");
check("bold, code, code blocks, headings, links and @names are drawn", [...txt.querySelectorAll("b")].map((n) => n.textContent).join() === "標題,粗體" && txt.querySelector("code").textContent === "code<b>"
  && txt.querySelector("pre").textContent === "let x = '<img src=x>';" && txt.querySelectorAll(".at-bot").length === 1 && txt.querySelector("a").getAttribute("href") === "https://example.com/a?b=1" && txt.querySelector("a").rel.includes("noopener"), txt.outerHTML);
tables.messages.push(say("d5", "三件事：\n- 一\n- **二**\n10. 三\n完", 1));
d.dispatchEvent(new w.Event("visibilitychange")); await wait(400);
const listed = [...d.querySelectorAll("#messages .msg")].pop();
check("list lines are drawn as items, with the text around them", [...listed.querySelectorAll(".item")].map((n) => n.textContent).join("|") === "• 一|• 二|10. 三" && listed.querySelector(".item b")?.textContent === "二" && listed.querySelector(".text").textContent.startsWith("三件事：\n") && listed.querySelector(".text").textContent.endsWith("完"), listed.outerHTML);
tables.messages.pop();
check("nothing in them is read as HTML, and other links stay text", !txt.querySelector("img") && list[2].querySelector(".text").textContent === "javascript:alert(1) ** 不是粗體" && !list[2].querySelector(".text a, .text b"));
check("each day is named", d.querySelectorAll("#messages .day").length === 2 && [...d.querySelectorAll("#messages .day")].pop().textContent === "今天", [...d.querySelectorAll("#messages .day")].map((n) => n.textContent).join());
const css = fs.readFileSync(dir + "style.css", "utf8");
check("the same sender in a row shows one name; your own are marked", list[1].querySelector(".face") && !list[1].classList.contains("cont") && list[2].classList.contains("cont") && list[3].classList.contains("me") && !list[3].classList.contains("cont"));
check("beside what is said there is a face to go down with you, and the next one of a run waits behind a cover", list[1].classList.contains("talk") && list[2].classList.contains("talk") && list[2].querySelector(".avatar .face") && !list[3].querySelector(".avatar")
  && /\.msg\.talk > \.avatar > \* \{ position: sticky;/.test(css) && /\.msg\.cont\.talk:not\(\.me\)::before \{ content: "";/.test(css), list[2].outerHTML);
tables.messages = old;
d.dispatchEvent(new w.Event("visibilitychange")); await wait(400);
}

// --- pdf-view.html: the CSP allows its own script and PDF.js, nothing else
const pv = fs.readFileSync(dir + "pdf-view.html", "utf8");
const csp = pv.match(/Content-Security-Policy" content="([^"]*)"/)[1];
const want = `'sha256-${crypto.createHash("sha256").update(pv.match(/<script>([\s\S]*?)<\/script>/)[1]).digest("base64")}'`;
const scripts = csp.match(/script-src ([^;]*)/)[1].split(" ");
check("pdf-view.html's CSP has the hash of its script", scripts.includes(want), `should be ${want}`);
check("pdf-view.html can load only PDF.js: before a file is here, its script narrows the CSP to PDF.js's own folder", csp.startsWith("default-src 'none'") && !/unsafe-eval'|unsafe-inline/.test(scripts.join(" ").replace("'wasm-unsafe-eval'", ""))
  && !/https?:\/\//.test(csp) && /const LIB = new URL\("vendor\/pdfjs-dist-[\d.]+\/", document\.baseURI\)\.href;\n.*\n.*content: csp\.content\.replaceAll\("http: https:", LIB\)/.test(pv)
  && !csp.replaceAll("http: https:", "").match(/https?:/), csp);

// --- video, audio, pictures a browser may not show, and Office files
const show = async (...list) => {
  signedUrls = { ...signedUrls, ...Object.fromEntries(list.map((f) => [f.path, `${SIGN}${f.path}?token=t1`])) };
  tables.messages.push({ id: `m-${list[0].path}`, sender_kind: "agent", sender_agent_id: A, body: "", created_at: iso(0), hop: 1, attachments: list });
  d.dispatchEvent(new w.Event("visibilitychange"));
  await wait(400);
};
const latest = () => [...d.querySelectorAll("#messages .msg")].pop().querySelector(".attachments");
const P = (n, name) => `ws1/ch1/${String(n).padStart(8, "0")}-2222-2222-2222-222222222222-${name}`;
const mov = { path: P(1, "a.mov"), name: "IMG_1.MOV", mime: "video/quicktime", size: 30 << 20 }, m4a = { path: P(2, "b.m4a"), name: "錄音.m4a", mime: "audio/mp4", size: 2 << 20 };
const heic = { path: P(3, "c.heic"), name: "IMG_3.HEIC", mime: "image/heic", size: 3 << 20 }, word = { path: P(4, "d.docx"), name: "合約.docx", mime: "application/octet-stream", size: 40 << 10 };
const oldDoc = { path: P(5, "e.doc"), name: "舊.doc", mime: "application/octet-stream", size: 40 << 10 };
stored[`${SIGN}${word.path}?token=t1`] = enc.encode("PK fake");
await show(mov, m4a, heic, word, oldDoc);
check("a mov gets a player", latest().querySelector("video")?.getAttribute("src").includes("a.mov"));
const player = latest().querySelector("audio"), audioCard = latest().querySelector(".audio-card");
check("audio gets a player with its name and a download", player?.hasAttribute("controls") && audioCard.textContent.includes("錄音.m4a") && !!audioCard.querySelector("a.file-dl"), audioCard?.innerHTML);
tables.messages.push({ id: "msg-next", sender_kind: "human", sender_user_id: U, body: "next", created_at: iso(0), hop: 0 });
d.dispatchEvent(new w.Event("visibilitychange")); await wait(400);
check("the same <audio> survives a re-render", d.querySelector("#messages audio") === player && d.contains(player));
const of = (name) => [...d.querySelectorAll("#messages .file-card")].find((c) => c.textContent.includes(name));
const media = (part) => [...d.querySelectorAll("#messages video, #messages audio, #messages img")].find((n) => n.getAttribute("src")?.includes(part));
const fail = async (part) => { media(part).dispatchEvent(new w.Event("error")); await wait(400); };
await fail("a.mov");
check("a player that fails once is tried again with a new link", !!media("a.mov") && !of("IMG_1.MOV"));
await fail("a.mov");
check("a format the browser can't play becomes a card with the reason and a download", !media("a.mov") && of("IMG_1.MOV")?.textContent.includes("播不了") && !!of("IMG_1.MOV").querySelector("a.file-dl"), of("IMG_1.MOV")?.outerHTML);
await fail("c.heic"); await fail("c.heic");
check("a picture the browser can't show does too", !media("c.heic") && of("IMG_3.HEIC")?.textContent.includes("顯示不了"));
const pictureWidth = (part, value) => Object.defineProperty(media(part), "videoWidth", { value, configurable: true }); // jsdom plays nothing
await show({ path: P(6, "hevc.mp4"), name: "hevc.mp4", mime: "video/mp4", size: 99 });
pictureWidth("hevc.mp4", 0); media("hevc.mp4").dispatchEvent(new w.Event("loadedmetadata")); await wait();
check("a video with sound but no picture is not left as a black box", !media("hevc.mp4") && of("hevc.mp4")?.textContent.includes("播不了"));
await show({ path: P(7, "ok.mp4"), name: "ok.mp4", mime: "video/mp4", size: 99 });
await fail("ok.mp4"); pictureWidth("ok.mp4", 640); media("ok.mp4").dispatchEvent(new w.Event("loadedmetadata")); await fail("ok.mp4");
check("a link that expires again after working doesn't count as a bad format", !!media("ok.mp4"));

check("an old .doc is download only", !of("舊.doc").querySelector("button") && of("舊.doc").textContent.includes("不能預覽"));
of("合約.docx").querySelector("button").click(); await wait();
frame = vbody.querySelector("iframe");
check("a Word file opens in its own sandboxed frame", frame?.getAttribute("sandbox") === "allow-scripts" && /\/office-view\.html\?v=\d+$/.test(frame.getAttribute("src")), vbody.innerHTML);
handed.length = 0; frame.contentWindow.postMessage = (...a) => handed.push(a);
fromFrame(frame, { type: "ready" }); // says "pdf"
check("a message of the other viewer is ignored", handed.length === 0);
const office = (data) => fromFrame(frame, { botdle: "office", ...data });
office({ type: "ready" });
check("it gets the bytes", new TextDecoder().decode(handed[0]?.[0].bytes) === "PK fake");
office({ type: "error", code: "old" });
check("a locked or old Office file says so", vbody.textContent.includes("有密碼，或是舊版") && !vbody.querySelector("iframe"), vbody.textContent);
viewer.close();
for (const code of ["toString", "constructor", "other"]) {
  of("合約.docx").querySelector("button").click(); await wait(); frame = vbody.querySelector("iframe"); office({ type: "error", code });
  if (vbody.textContent !== "這份文件預覽不出來。請下載後開啟。") check(`error ${code}`, false, vbody.textContent);
  viewer.close();
}

// Only a 404 says a file is gone: without a connection the request fails, and nothing is claimed.
const openWord = async () => { of("合約.docx").querySelector("button").click(); await wait(); frame = vbody.querySelector("iframe"); };
head = () => { throw new TypeError("Failed to fetch"); };
await openWord();
check("without a connection, a preview does not speak of a new version", !!frame && vbody.querySelector("iframe") === frame && !vbody.textContent.includes("有新版本"), vbody.innerHTML);
viewer.close();
// A page left open through many publishes: the frame's page is not online any more.
head = () => ({ status: 404 });
await openWord();
check("a preview that is no longer online says to reload, instead of loading for ever", !vbody.querySelector("iframe") && vbody.textContent.includes("有新版本")
  && vbody.querySelector("button")?.textContent === "立即更新", vbody.innerHTML);
viewer.close();
// The answer can come late: after the frame has shown its document, or with another file open.
let late;
head = () => new Promise((r) => { late = r; });
await openWord(); office({ type: "shown" });
late({ status: 404 }); await wait();
check("a late 404 leaves a document that did show", !!frame && vbody.querySelector("iframe") === frame, vbody.innerHTML);
viewer.close();
await openWord(); of("x.html").querySelector("button").click(); await wait();
late({ status: 404 }); await wait();
check("a late 404 leaves the file opened meanwhile", !!vbody.querySelector("pre") && !vbody.textContent.includes("有新版本"), vbody.innerHTML);
head = () => ({ status: 200 }); viewer.close();

d.querySelectorAll("#attach-list button.x").forEach((b) => b.click());
pick(new File(["x"], "IMG.MOV", { type: "video/quicktime" }), new File(["x"], "v.m4a", { type: "audio/x-m4a" }), new File(["x"], "p.HEIC", { type: "" }), new File(["PK"], "b.xlsx", { type: "" }));
const more = [...d.querySelectorAll("#attach-list .tile")];
check("picked video, audio, pictures and Office files can all be opened first", more.length === 4 && more.every((t) => t.querySelector("button.open")));
more[1].querySelector("button.open").click(); await wait();
check("picked audio plays in the viewer", vbody.querySelector("audio")?.getAttribute("src").startsWith("blob:"), vbody.innerHTML);
viewer.close();
more[2].querySelector("button.open").click(); await wait();
vbody.querySelector("img").dispatchEvent(new w.Event("error"));
check("a picked file the browser can't show says it can still be sent", vbody.textContent.includes("還是可以傳"), vbody.textContent);
viewer.close();
pick(new File([new Uint8Array((25 << 20) + 1)], "long.mp3", { type: "audio/mpeg" }));
check("audio over 25 MB is turned away", say().includes("最多 25 MB"), say());

// --- another language, picked in the account menu while the page is in use
const picker = d.querySelector("#account-menu [data-lang]");
const pickLang = (code) => { picker.value = code; picker.dispatchEvent(new w.Event("change")); };
check("the picker offers the device's language and every language by its own name", [...picker.children].map((o) => o.textContent).join() === "跟著裝置,繁體中文,English", picker.textContent);
d.getElementById("body").value = "half a sentence";
sheet("echo2"); d.getElementById("bot-sheet").open = false; sheet("orca"); d.getElementById("channel-gear").click(); d.getElementById("add-open").click();
pickLang("en");
// Everything the page says itself, with the texts for screen readers and tooltips; what people and bots wrote or named is theirs.
const theirs = new Set(["Echo Bot（內建）", "繁體中文"]);
for (const list of Object.values(tables)) for (const r of list) for (const k of ["body", "name", "display_name", "action_summary", "decision_note"]) if (r[k]) theirs.add(r[k]);
for (const m of tables.messages) for (const a of m.attachments ?? []) theirs.add(a.name);
const ours = (s) => [...theirs].sort((a, b) => b.length - a.length).reduce((x, y) => x.split(y).join(""), s ?? "");
const leftOver = [];
const look = (n) => {
  if (n.classList?.contains("text") || n.localName === "script" || n.localName === "style" || n.classList?.contains("card-about")) return;
  for (const k of ["title", "aria-label", "placeholder", "alt"]) if (/[\u3000-\u9fff\uff08-\uff5e]/.test(ours(n.getAttribute?.(k)))) leftOver.push(`${k}=${n.getAttribute(k)}`);
  for (const c of n.childNodes) if (c.childNodes) look(c); else if (/[\u3000-\u9fff\uff08-\uff5e]/.test(ours(c.textContent))) leftOver.push(c.textContent);
};
look(d.body);
check("in English nothing of the page is left in Chinese", !leftOver.length, [...new Set(leftOver)].join(" | "));
check("English: status, chain, cards and settings", /Online|Asleep/.test(d.getElementById("bots").textContent) && d.getElementById("messages").textContent.includes("@echo replied in") && d.getElementById("channel-settings").textContent.includes("Bot-to-bot turns"), d.getElementById("messages").textContent.slice(0, 300));
check("the page says which language it is in, and the choice is kept", d.documentElement.getAttribute("lang") === "en" || d.documentElement.lang === "en", d.documentElement.lang);
check("the choice is kept on this device", localStorage.getItem("botdle.lang") === "en");
check("what was being typed stays", d.getElementById("body").value === "half a sentence");
pickLang("");
check("following the device again forgets the choice", localStorage.getItem("botdle.lang") === null);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
