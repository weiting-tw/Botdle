// The audit log on the page: who gets the button, a sentence for each event,
// filters, pages and the raw entry. web/app.js with a mocked Supabase client
// that answers the page's filters, order and limit like PostgREST does.
//   cd web/tests && npm install jsdom@25 && node audit.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
process.env.TZ = "Asia/Taipei"; // days in the filter are the person's own
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-audit-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const as = process.argv[2] ?? "all";
if (as === "all") { // one page for each role, as each signs in anew, and one (an admin's) for when 🔒 kinds are listed
  const { spawnSync } = await import("child_process");
  const codes = ["member", "admin", "locks"].map((r) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), r], { encoding: "utf8" })).map((r) => { process.stdout.write(r.stdout + r.stderr); return r; });
  const sum = codes.map((r) => /(\d+)\/(\d+) passed\s*$/.exec(r.stdout) ?? [0, 0, 1]);
  console.log(`${sum.reduce((n, m) => n + Number(m[1]), 0)}/${sum.reduce((n, m) => n + Number(m[2]), 0)} passed in all`);
  process.exit(codes.every((r) => r.status === 0) ? 0 : 1);
}

const WS = "ws1", ME = "11111111-0000-4000-8000-000000000001", ANN = "22222222-0000-4000-8000-000000000002", GONE = "33333333-0000-4000-8000-000000000003", LOST = "44444444-0000-4000-8000-000000000004";
const agent = (id, handle, x = {}) => ({ id, handle, display_name: handle.toUpperCase(), workspace_id: WS, created_by: ANN, duty: null, ...x });
let seq = 0;
const entry = (action, x = {}) => ({ id: ++seq, workspace_id: WS, at: `2026-12-${String(10 + Math.min(seq, 14)).padStart(2, "0")}T04:00:00+00:00`, actor_kind: "human", actor_user_id: ANN, actor_agent_id: null, actor_connector_id: null, action, target_type: null, target_id: null, detail: {}, ...x });
const user = (id) => ({ target_type: "user", target_id: id });
const bot = (id = "a1") => ({ actor_agent_id: id, target_type: "agent", target_id: id });
const byBot = (x = {}) => ({ actor_kind: "connector", actor_user_id: null, actor_agent_id: "a1", target_type: "connector", target_id: "k1", ...x });
const asks = { target_type: "approval", target_id: "7c1e9a52-3f0b-4d8e-9b6a-2a51c0d4e917" };
// One of each kind that the hub writes, with the detail it writes, and what the page has to say.
const cases = [
  [entry("workspace.bootstrapped", { target_type: "workspace", target_id: WS }), "ann 建立了工作區"],
  [entry("workspace.renamed", { target_type: "workspace", target_id: WS, detail: { from: "舊名", to: "新名" } }), "ann 把工作區名稱從「舊名」改成「新名」"],
  [entry("member.role_changed", { ...user(ME), detail: { from: "member", to: "admin" } }), "ann 把 你 從成員改成管理員"],
  [entry("member.removed", { ...user(GONE), detail: { left: false, role: "member", cancelled_codes: 0, revoked_connectors: 1, revoked_credentials: 0 } }), "ann 把 gone 移出工作區"],
  [entry("member.removed", { ...user(GONE), actor_user_id: GONE, detail: { left: true, role: "admin" } }), "gone 離開了工作區"],
  [entry("member.renamed", { ...user(ANN), detail: { from: null, to: "Ann" } }), "ann 把自己的名字改成「Ann」"],
  [entry("member.renamed", { ...user(ANN), detail: { from: "Ann", to: null } }), "ann 拿掉了自己的名字"],
  [entry("agent.renamed", { ...bot(), detail: { from: "SCOUT", to: "偵察兵" } }), "ann 把 @scout 顯示的名字改成「偵察兵」"],
  [entry("pairing.approved", { ...bot(), detail: { channels: ["ch1"], requested_name: "scout" } }), "ann 核准了 @scout 的連線"],
  [entry("connector.paired", byBot({ detail: { approved_by: ANN, mode: "polling", token_prefix: "bdl_abcdef", joined: false } })), "@scout 建立了連線（ann 核准）"],
  [entry("connector.credential_added", byBot({ detail: { approved_by: ME, token_prefix: "bdl_abcdef", joined: true } })), "@scout 從另一個地方也接上了（你 核准）"],
  [entry("connector.token_reissued", byBot({ detail: { token_prefix: "bdl_abcdef" } })), "@scout 重新領了一次憑證"],
  [entry("connector.connected", byBot({ detail: { from: "offline", version: "1" } })), "@scout 上線了"],
  [entry("connector.disconnected", byBot()), "@scout 結束了連線"],
  [entry("connector.revoked", { ...bot(), target_type: "connector", target_id: "k1", detail: { failed_events: 0, reason: "掉了筆電" } }), "ann 撤銷了 @scout 的連線"],
  [entry("agent.deleted", { ...bot("a9"), detail: { handle: "old", left_channels: 1 } }), "ann 刪除了 @old"],
  [entry("agent.human_only_changed", { ...bot(), detail: { human_only: true } }), "ann 把 @scout 設成只聽真人"],
  [entry("agent.human_only_changed", { ...bot(), detail: { human_only: false } }), "ann 讓 @scout 也能被其他 bot 叫醒"],
  [entry("agent.duty_changed", { ...bot(), detail: { channel_id: null, from: null, to: "查資料" } }), "ann 改了 @scout 的預設職務"],
  [entry("agent.duty_changed", { ...bot(), detail: { channel_id: "ch1", from: "查資料", to: null } }), "ann 改了 @scout 在 #general 的職務"],
  [entry("agent.permission_changed", { ...bot(), detail: { layer: "bot_owner", channel_id: null, action: "wake_bots", allowed: false } }), "ann 關掉了 @scout 的「叫醒其他 bot」（bot 擁有者的設定）"],
  [entry("agent.permission_changed", { ...bot(), detail: { layer: "workspace", channel_id: null, action: "attach_files", allowed: true } }), "ann 打開了 @scout 的「傳檔案」（工作區的設定）"],
  [entry("agent.permission_changed", { ...bot(), detail: { layer: "workspace", channel_id: "ch1", action: "create_tasks", allowed: false } }), "ann 關掉了 @scout 的「交任務給其他 bot」（#general）"],
  [entry("agent.permission_changed", { ...bot(), detail: { layer: "workspace", channel_id: null, action: "fly", allowed: false } }), "ann 關掉了 @scout 的「fly」（工作區的設定）"],
  [entry("channel.brief_changed", { target_type: "channel", target_id: "ch1", detail: { version: 3, changed: ["goal", "notes"], goal: "上線<b>首頁</b>", scope: "", done_when: "", notes: "密語" } }), "ann 改了 #general 的說明（第 3 版：目標、備註）"],
  [entry("channel.brief_changed", { target_type: "channel", target_id: "ch-gone", detail: { version: 1, changed: ["goal"], goal: "x" } }), "ann 改了 已刪除的頻道 的說明（第 1 版：目標）"],
  [entry("channel.paused", { target_type: "channel", target_id: "ch1", detail: { from: null, to: "2026-12-24T04:00:00+00:00", failed_events: 2 } }), "ann 暫停了 #general"],
  [entry("channel.resumed", { target_type: "channel", target_id: "ch1", detail: { from: "2026-12-24T04:00:00+00:00", to: null, failed_events: 0 } }), "ann 讓 #general 恢復了"],
  [entry("channel.daily_budget_changed", { target_type: "channel", target_id: "ch1", detail: { from: null, to: 50, failed_events: 0 } }), "ann 把 #general 的 bot 每天最多發幾則改成 50"],
  [entry("channel.daily_budget_changed", { actor_kind: "system", actor_user_id: null, target_type: "channel", target_id: "ch1", detail: { from: 50, to: null, failed_events: 0 } }), "系統 拿掉了 #general 的 bot 每日則數限制"],
  [entry("task.reassigned", { actor_agent_id: "a2", target_type: "message", target_id: "m1", detail: { from_agent_id: "a1", to_agent_id: "a2" } }), "ann 把 @scout 的任務改交給 @coder"],
  [entry("approval.requested", { ...asks, actor_kind: "agent", actor_user_id: null, actor_agent_id: "a1", detail: { channel_id: "ch1", message_id: "m1", approver_ids: [], expires_at: null } }), "@scout 在 #general 請人核准一件事"],
  [entry("approval.requested", { ...asks, detail: { channel_id: "ch1", message_id: "m2", approver_ids: [ME], expires_at: null } }), "ann 在 #general 請人核准一件事"],
  [entry("approval.cancelled", { ...asks, actor_kind: "agent", actor_user_id: null, actor_agent_id: "a1", detail: { channel_id: "ch1", message_id: "m1" } }), "@scout 收回了在 #general 的核准請求"],
  [entry("approval.approved", { ...asks, detail: { channel_id: "ch1", message_id: "m1", result_message_id: "m3", has_note: true, requested_by_agent_id: "a1", requested_by_user_id: null } }), "ann 核准了 @scout 在 #general 的請求"],
  [entry("approval.rejected", { ...asks, detail: { channel_id: "ch-gone", message_id: "m2", result_message_id: "m4", has_note: false, requested_by_agent_id: null, requested_by_user_id: ME } }), "ann 拒絕了 你 在 已刪除的頻道 的請求"],
  // Kinds this page has never heard of, and people and things that are gone.
  [entry("agent.moved", bot()), "ann 做了其他動作（agent.moved），對象是 @scout"],
  [entry("toString", { target_type: "user", target_id: ANN }), "ann 做了其他動作（toString），對象是 ann"],
  [entry("robot.dance", { actor_kind: "system", actor_user_id: null }), "系統 做了其他動作（robot.dance）"],
  [entry("approval.expired", asks), "ann 做了其他動作（approval.expired）"],
  [entry("member.role_changed", { ...user(LOST), actor_user_id: null, detail: { from: "admin", to: "boss" } }), "已刪除的帳號 把 成員 44444444 從管理員改成boss"],
  [entry("channel.brief_changed", { target_type: "channel", target_id: "ch1" }), "ann 改了 #general 的說明"],
];
const T = {
  workspaces: [{ id: WS, name: "W", owner_id: ANN }],
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }],
  agents: [agent("a1", "scout"), agent("a2", "coder"), agent("a9", "old", { archived_at: "2026-12-01T00:00:00Z" })],
  connectors: [], message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], channel_briefs: [], channel_members: [], messages: [],
  workspace_members: [{ workspace_id: WS, user_id: ME, role: as === "member" ? as : "admin" }],
  audit_log: [...cases.map(([e]) => e), entry("robot.dance", { workspace_id: "ws2" })], // the last is another workspace's
};
let people = [{ user_id: ME, name: "me", role: as }, { user_id: ANN, name: "ann", role: "owner" }, { user_id: GONE, name: "gone", role: null }];
const asked = [], rpcs = []; let peopleError = null, logError = null, slow = 0, slowNames = 0, mayLock = false, slowLock = 0;
const cmp = { eq: (a, b) => String(a) === b, lt: (a, b) => a < b, gte: (a, b) => a >= b };
function from(t) {
  const tests = [], q = { log: [] }; let desc = false, max = Infinity;
  q.then = (ok, no) => {
    const late = t === "audit_log" ? slow : 0; slow = t === "audit_log" ? 0 : slow;
    if (t === "audit_log") asked.push(q.log);
    const rows = structuredClone(T[t]).filter((r) => tests.every((f) => f(r)));
    if (desc && t === "audit_log") rows.reverse();
    const answer = t === "audit_log" && logError ? { data: null, error: { message: logError } } : { data: rows.slice(0, max), error: null };
    return wait(late).then(() => answer).then(ok, no);
  };
  for (const m of ["select", "in", "gte", "lt", "not", "or"]) q[m] = (...a) => { q.log.push([m, ...a]); return q; };
  q.eq = (k, v) => { q.log.push(["eq", k, v]); tests.push((r) => !(k in r) || r[k] === v); return q; };
  q.order = (k, o) => { desc = o?.ascending === false; return q; };
  q.limit = (n) => { max = n; return q; };
  if (t !== "audit_log") return q;
  const time = (v) => (/^\d{4}-/.test(v) ? Date.parse(v) : v);
  q.lt = (k, v) => { tests.push((r) => cmp.lt(time(r[k]), time(v))); return q; };
  q.gte = (k, v) => { tests.push((r) => cmp.gte(time(r[k]), time(v))); return q; };
  q.not = (k, op, v) => { if (op !== "in") throw new Error(op); const list = v.slice(1, -1).split(","); tests.push((r) => !list.includes(r[k])); return q; };
  q.or = (s) => {
    const m = /^actor_user_id\.eq\.([\w-]+),and\(target_type\.eq\.user,target_id\.eq\.([\w-]+)\)$/.exec(s);
    if (!m) throw new Error(`the mock can't read ${s}`);
    tests.push((r) => r.actor_user_id === m[1] || (r.target_type === "user" && r.target_id === m[2])); return q;
  };
  return q;
}
let authCb, sub;
globalThis.__mock = { createClient: () => ({
  from, rpc: async (fn, args) => { rpcs.push([fn, args]); if (fn === "e2e_enabled") { const data = mayLock; await wait(slowLock); return { data, error: null }; } if (fn === "audit_people") { const ms = slowNames; slowNames = 0; await wait(ms); } return fn !== "audit_people" ? { data: [], error: null } : peopleError ? { data: null, error: { message: peopleError } } : { data: structuredClone(people), error: null }; },
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => (sub = { on: () => sub, subscribe: (cb) => { sub.status = cb; return sub; } }),
  removeChannel: () => {},
}) };
globalThis.fetch = async (url) => {
  const p = url.split("/functions/v1/api")[1];
  return p === "/owner/bootstrap" ? { ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: ANN } }) } : { ok: false, json: async () => ({}) };
};
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "((f) => { globalThis.__tick = f; })(");
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(dir + "i18n.js", path.join(tmp, "i18n.js"));
fs.cpSync(dir + "faces.js", path.join(tmp, "faces.js"));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
let phone = false; // a phone, or else a wide desk screen
globalThis.matchMedia = (q) => ({ get matches() { return q.includes("max-width: 760px") ? phone : !phone; }, addEventListener() {} });
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));

const d = w.document, $ = (id) => d.getElementById(id) ?? d.createElement("div");
const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${as}: ${n}${ok ? "" : `  ${info ?? ""}`}`); };
const done = () => { console.log(`${results.filter(Boolean).length}/${results.length} passed`); process.exit(results.every(Boolean) ? 0 : 1); };
const rows = () => [...d.querySelectorAll("#audit-list > li")];
const says = () => rows().map((li) => li.querySelector(".audit-what")?.textContent);
const title = () => $("audit-filter-title").textContent;
const pick = async (id, value) => { $(id).value = value; $(id).dispatchEvent(new w.Event("change", { bubbles: true })); await wait(); };
const open = async () => { $("audit-sheet").open = false; $("audit-open").click(); await wait(); };

authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: ME, email: "me@example.com" } });
await wait(); sub.status("SUBSCRIBED"); await wait();

check("there is a button for it, which only owners and admins see", d.getElementById("audit-open") && $("audit-open").hidden === (as === "member"));
check("nothing of it is read before it is opened", !asked.length && !rpcs.some(([fn]) => fn === "audit_people"));

// --- "More" at the bottom of the side
const folded = () => $("more-fold").getAttribute("aria-expanded") === "false" && $("more").hidden;
check("More starts folded, and says what it folds", folded() && $("more-fold").getAttribute("aria-controls") === "more" && $("more-fold").textContent === "更多");
// Inside a hidden box nothing can be reached with Tab; the buttons' own `hidden` is left to what they mean.
check("both buttons are folded away by the box around them, not the install button", ["audit-open", "guide-open"].every((id) => $("more").contains(d.getElementById(id)))
  && !$("more").contains(d.querySelector("#sidebar .install")) && d.querySelector("#sidebar .install").compareDocumentPosition($("more-fold")) & w.Node.DOCUMENT_POSITION_FOLLOWING);
check("the first steps are for who connects bots: an owner or admin. More is for everyone: how the page looks is there", $("guide-open").hidden === (as === "member") && !$("more-fold").hidden && !$("look-open").hidden && $("more").contains($("look-open")));
$("more-fold").click();
check("pressed, it opens, and the device remembers", !folded() && $("more-fold").getAttribute("aria-expanded") === "true" && localStorage.getItem("botdle.more") === "open", localStorage.getItem("botdle.more"));
$("more-fold").click();
check("pressed again, it folds, and that is remembered too", folded() && localStorage.getItem("botdle.more") !== "open");
const find = async (text) => { $("search-open").click(); $("search-text").value = text; $("search-text").dispatchEvent(new w.Event("input", { bubbles: true })); await wait(450); return d.getElementById("hit-f-audit"); };
if (as === "member") {
  check("who may not read it doesn't find it by searching either", !await find("稽核"));
  done();
}
if (as === "locks") {
  const kinds = () => [...$("audit-kind").querySelectorAll("option")].map((o) => o.value), listed = () => kinds().some((k) => k.startsWith("e2e.")) && [...$("audit-kind").children].some((n) => /🔒/.test(n.label));
  // Reads the channels again, as when the network is back.
  const again = async () => { w.dispatchEvent(new w.Event("online")); await wait(500); };
  const speak = async (code) => { const n = d.querySelector("[data-lang]"); n.value = code; n.dispatchEvent(new w.Event("change")); await wait(); };
  const room = { id: "ch2", name: "vault", workspace_id: WS, hop_limit: 10, e2e: true };
  // The 🔒 entry is older than the first page.
  T.audit_log = [entry("robot.dance"), entry("e2e.rekeyed", { target_type: "channel", target_id: "ch-gone" }), ...Array.from({ length: 55 }, () => entry("member.role_changed", { ...user(GONE), detail: { from: "member", to: "admin" } }))];
  await open();
  check("not let into 🔒, and no 🔒 channel here: its kinds are not listed", !listed() && kinds().includes("channel.archived") && kinds().at(-1) === "other", kinds().join());
  await pick("audit-kind", "other");
  check("... and Other doesn't take them for unknown ones", says().length === 1 && says()[0].includes("robot.dance"), says().join(" | "));
  await pick("audit-kind", "member.role_changed");
  T.channels.push(room); await again();
  check("a 🔒 channel in the workspace: listed, for who isn't let into 🔒 as well, and what was picked stays", listed() && $("audit-kind").value === "member.role_changed", `${$("audit-kind").value} ${kinds().join()}`);
  T.channels[1] = { ...room, archived_at: "2026-12-20T00:00:00Z" }; await again();
  check("also when it is archived", listed());
  await pick("audit-kind", "e2e.bot_key"); await speak("en");
  check("a 🔒 kind that is picked stays so in another language", listed() && $("audit-kind").value === "e2e.bot_key", $("audit-kind").value);
  await speak("zh-Hant");
  T.channels.pop(); await again();
  check("the channel is gone: not listed, all is picked instead, and all is what shows", !listed() && $("audit-kind").value === "" && title() === "篩選" && rows().length === 50, `${$("audit-kind").value} ${title()} ${rows().length}`);
  $("audit-more").click(); await wait();
  check("further back is an entry about 🔒: it shows, and now the kinds are listed", rows().length === 57 && says().some((s) => s.includes("也換了鑰匙")) && listed(), `${rows().length} ${kinds().join()}`);
  await pick("audit-kind", "e2e.rekeyed");
  check("... and can be picked", says().length === 1 && $("audit-kind").value === "e2e.rekeyed", says().join(" | "));
  await pick("audit-kind", "member.removed");
  check("... and stay listed while something else is shown", !rows().length && listed());
  // The next person in this tab. supabase-js tells of one sign-in twice, each time with an object of its own.
  authCb("SIGNED_OUT", null); await wait();
  T.audit_log = [entry("member.removed", { ...user(GONE), detail: {} })]; T.workspace_members.push({ workspace_id: WS, user_id: LOST, role: "admin" });
  mayLock = true; slowLock = 900;
  const lost = { access_token: "jwt", user: { id: LOST, email: "lost@example.com" } };
  authCb("SIGNED_IN", lost); authCb("INITIAL_SESSION", structuredClone(lost)); await wait(); sub.status("SUBSCRIBED"); await wait(100);
  await open(); await pick("audit-kind", "member.removed");
  check("the next person: not listed for what the last one saw", !listed() && kinds().length > 1, kinds().join());
  await wait(900);
  check("let into 🔒, which the server says later: listed without opening it again, and what was picked stays", listed() && $("audit-kind").value === "member.removed", `${$("audit-kind").value} ${kinds().join()}`);
  // Signed in again and gone before the server says so: that is not the next person's.
  authCb("SIGNED_OUT", null); await wait(); authCb("SIGNED_IN", structuredClone(lost)); await wait();
  authCb("SIGNED_OUT", null); await wait(); mayLock = false; slowLock = 0;
  authCb("SIGNED_IN", { access_token: "jwt", user: { id: ME, email: "me@example.com" } }); await wait(); sub.status("SUBSCRIBED"); await wait(100);
  await open();
  await wait(900);
  check("the server's yes comes after they left: not listed for the next person", !listed() && kinds().length > 1, kinds().join());
  check("... and not for who comes after them", !listed() && kinds().length > 1, kinds().join());
  done();
}
const hit = await find("history");
check("found by searching, also by a word of the other language", hit?.textContent.includes("稽核紀錄"), hit?.textContent);
hit?.click(); await wait();
check("and it opens from there while More is folded", $("audit-sheet").open && folded());
$("audit-sheet").open = false; asked.length = 0; rpcs.length = 0;

// --- the filters fold away
const box = () => $("audit-filter-box"), press = async () => { box().querySelector("summary")?.click(); await wait(20); };
phone = true; await open();
check("on a phone the filters start folded", !box().open && box().contains(d.getElementById("audit-filters")) && title() === "篩選", title());
phone = false; await open();
check("on a desk screen they start open", box().open);
await press(); await open();
check("folded by hand, they stay folded the next time", !box().open);
phone = true; await press(); await open();
check("opened by hand on a phone, they stay open", box().open);
phone = false;

// --- it can't be read the first time
logError = "canceling statement due to statement timeout"; await open();
const choices = (id) => [...$(id).querySelectorAll("option")].map((o) => o.textContent);
check("can't be read at the first try: the filters still have their choices, with all picked", $("audit-note").textContent.includes("讀不到") && $("audit-kind").value === "" && choices("audit-kind")[0] === "全部" && choices("audit-kind").includes("改角色") && $("audit-person").value === "" && choices("audit-person")[0] === "全部", choices("audit-kind").join());
logError = null;

// --- a sentence for each event
await open();
const newest = [...cases].reverse();
check("another workspace's entries are not shown, even to who may read them", rows().length > 0 && rows().every((li) => JSON.parse(li.querySelector("pre").textContent).workspace_id === WS), says()[0]);
check("the newest come first", $("audit-sheet").open && says().length === cases.length && says()[0] === newest[0][1], says().join(" | "));
for (const [i, [e, want]] of newest.entries()) check(`${e.action}: ${want}`, says()[i] === want, says()[i]);
check("each says when", rows().length > 0 && rows().every((li) => li.querySelector("time")?.getAttribute("datetime") && li.querySelector("time").textContent.includes("12")));
const briefRow = rows().find((li) => li.textContent.includes("第 3 版")) ?? d.createElement("li");
check("what was written is not in the sentence, only in the entry as it is stored", !briefRow.querySelector(".audit-what")?.textContent.includes("密語") && briefRow.querySelector("details:not([open]) pre")?.textContent.includes("密語"));
check("as text, never as HTML", briefRow.querySelector("pre")?.textContent.includes("上線<b>首頁</b>") && !briefRow.querySelector("pre b"));
check("the entry as stored has every column", ["id", "at", "actor_kind", "actor_user_id", "actor_agent_id", "actor_connector_id", "action", "target_type", "target_id", "detail"].every((k) => briefRow.querySelector("pre")?.textContent.includes(`"${k}"`)));
check("there is nothing to change or delete an entry with", rows().length > 0 && !d.querySelector("#audit-list button, #audit-list input"));

// --- filters
const options = (id) => [...$(id).querySelectorAll("option")].map((o) => o.textContent);
await pick("audit-kind", "member.role_changed");
check("the heading says one filter is applied", title() === "篩選 · 已套用 1 個", title());
check("by kind", says().length === 2 && says().every((s) => s.includes("改成")), says().join(" | "));
await pick("audit-kind", "other");
check("kinds the page doesn't know can be picked too", says().length === 4 && says().every((s) => s.includes("做了")), says().join(" | "));
await pick("audit-kind", "workspace.renamed");
check("a workspace's rename can be picked by kind", says().join() === "ann 把工作區名稱從「舊名」改成「新名」", says().join(" | "));
await pick("audit-kind", "");
check("people to pick from, removed ones too", ["你", "ann", "gone"].every((n) => options("audit-person").some((o) => o.startsWith(n))), options("audit-person").join());
await pick("audit-person", GONE);
check("by person: what they did, and what was done to them", says().join(" | ") === "gone 離開了工作區 | ann 把 gone 移出工作區", says().join(" | "));
await pick("audit-kind", "agent.deleted");
check("two are counted", title() === "篩選 · 已套用 2 個", title());
check("nothing fits: it says so", !rows().length && $("audit-note").textContent.includes("沒有"), $("audit-note").textContent);
await pick("audit-kind", ""); await pick("audit-person", "");
check("none: only the name of the box", title() === "篩選", title());
T.audit_log = [entry("member.removed", { ...user(GONE), at: "2026-12-19T15:59:59+00:00" }), entry("workspace.bootstrapped", { at: "2026-12-19T16:00:00+00:00" }), entry("connector.connected", byBot({ at: "2026-12-20T15:59:59+00:00" })), entry("connector.disconnected", byBot({ at: "2026-12-20T16:00:00+00:00" }))];
await pick("audit-from", "2026-12-20"); await pick("audit-to", "2026-12-20");
check("by day, both days included, in the person's own time zone", says().join(" | ") === "@scout 上線了 | ann 建立了工作區", says().join(" | "));
check("the days count one each", title() === "篩選 · 已套用 2 個", title());
await pick("audit-from", ""); await pick("audit-to", "");

// --- page by page
T.audit_log = Array.from({ length: 120 }, () => entry("connector.connected", byBot()));
const all = T.audit_log.map((e) => String(e.id)).reverse();
const ids = () => rows().map((li) => JSON.parse(li.querySelector("pre").textContent).id).map(String);
await open();
check("50 at first, and a button for more", rows().length === 50 && !$("audit-more").hidden, rows().length);
if (rows()[0]) rows()[0].querySelector("details").open = true;
T.audit_log.push(entry("connector.disconnected", byBot())); // written meanwhile
$("audit-more").click(); $("audit-more").click(); await wait();
check("pressed twice it still reads one page", rows().length === 100, rows().length);
check("what was opened stays open", rows()[0]?.querySelector("details").open);
logError = "Failed to fetch"; $("audit-more").click(); await wait();
check("earlier entries can't be read: says why, and keeps the rows already read", $("audit-note").textContent.includes("讀不到") && $("audit-note").textContent.includes("連不到伺服器") && rows().length === 100, `${rows().length} ${$("audit-note").textContent}`);
logError = null; $("audit-more").click(); await wait();
check("pressed again once the error has gone, it reads the next page", rows().length === 120 && !$("audit-note").textContent, `${rows().length} ${$("audit-note").textContent}`);
check("all of it, none twice and none left out", ids().join() === all.join(), ids().length);
check("then there is no more to load", rows().length && $("audit-more").hidden);

// --- answers that come late, or not at all
T.audit_log = cases.map(([e]) => e);
slow = 400; $("audit-kind").value = "connector.revoked"; $("audit-kind").dispatchEvent(new w.Event("change", { bubbles: true })); await wait(50);
await pick("audit-kind", "agent.deleted"); await wait(500);
check("a slow answer to an earlier filter doesn't replace the later one", says().join() === "ann 刪除了 @old", says().join(" | "));
await pick("audit-kind", "");
logError = "Failed to fetch"; await open();
check("it can't be read: says why, and shows no old rows as if they were new", !rows().length && $("audit-note").textContent.includes("讀不到"), $("audit-note").textContent);
logError = null; peopleError = "Could not find the function public.audit_people"; await open();
check("no names: the log still shows, with who as far as the page can tell", rows().length === cases.length && says().at(-1) === "成員 22222222 建立了工作區", says().at(-1));
peopleError = "workspace owner or admin required"; await open();
check("no longer an admin: says that, instead of an empty log", !rows().length && $("audit-note").textContent.includes("管理員"), $("audit-note").textContent);
peopleError = null; await open();
peopleError = "workspace owner or admin required"; T.audit_log = []; await pick("audit-kind", "agent.deleted");
check("no longer an admin while it is open: a filter says so too", $("audit-note").textContent.includes("管理員"), $("audit-note").textContent);
peopleError = null; T.audit_log = cases.map(([e]) => e); $("audit-kind").value = "";
people = people.map((p) => p.user_id === ANN ? { ...p, name: "anna" } : p); slowNames = 300;
$("audit-sheet").open = false; $("audit-open").click(); await wait(50); await pick("audit-from", "2026-12-01"); await wait(400);
check("a day picked before the names are there: the names still come", says().at(-1) === "anna 建立了工作區", says().at(-1));
await pick("audit-from", ""); people = people.map((p) => p.user_id === ANN ? { ...p, name: "ann" } : p);
const named = people, NEW = "55555555-0000-4000-8000-000000000005", IDLE = "66666666-0000-4000-8000-000000000006";
people = [{ user_id: NEW, name: null, role: "admin" }, { user_id: IDLE, name: null, role: "member" }, ...named, { user_id: LOST, name: "zoe", role: "member" }];
T.audit_log = [entry("member.role_changed", { ...user(IDLE), actor_user_id: NEW, detail: { from: "member", to: "admin" } })]; await open();
check("people with no name are told by their id, not as two of one name", says().join() === "成員 55555555 把 成員 66666666 從成員改成管理員", says().join(" | "));
check("in the person filter too, and never as null", ["成員 55555555", "成員 66666666"].every((n) => options("audit-person").includes(n)) && !options("audit-person").join().includes("null"), options("audit-person").join());
check("they come after the named ones", options("audit-person").slice(-3).join() === "zoe,成員 55555555,成員 66666666", options("audit-person").join());
people = named; T.audit_log = cases.map(([e]) => e);
people = [...people, { user_id: LOST, name: "ann", role: "member" }]; await open();
check("two people with the same name are told apart", says().at(-1) === "ann (22222222) 建立了工作區" && options("audit-person").includes("ann (44444444)"), says().at(-1));

await pick("audit-from", "2026-12-01");
const other = d.querySelector("[data-lang]"); other.value = "en"; other.dispatchEvent(new w.Event("change")); await wait();
check("the heading changes language, with one filter in the singular", title() === "Filters · 1 filter applied", title());
await pick("audit-to", "2026-12-31");
check("and two in the plural", title() === "Filters · 2 filters applied", title());
const speak = async (code) => { other.value = code; other.dispatchEvent(new w.Event("change")); await wait(); };
$("audit-sheet").open = false; await speak("zh-Hant");
check("also when the language changes while the log is closed", title() === "篩選 · 已套用 2 個", title());
$("audit-sheet").open = true; await speak("en");
check("another language words it anew", says().at(-1) === "ann (22222222) created the workspace", says().at(-1));
check("and what it doesn't know, without a long id", says().includes("ann (22222222) took another action (approval.expired)") && says().includes("ann (22222222) took another action (agent.moved) on @scout"), says().join(" | "));
authCb("SIGNED_OUT", null); await wait();
check("signed out: no names or entries are left for the next person", !rows().length && !$("audit-person").textContent.includes("ann"), $("audit-person").textContent);
check("nor the days picked, nor a count of them", !$("audit-from").value && !$("audit-to").value && title() === "Filters", `${$("audit-from").value} ${title()}`);
phone = true; box().open = true; await open();
check("nor what they chose about the box: a phone starts folded again", !box().open);

// --- the page loaded again on a device where More was opened
$("more-fold").click(); $("more-fold").setAttribute("aria-expanded", "false"); $("more").hidden = true; // as in the file
await import(path.join(tmp, "app.mjs") + "?again");
check("opened More is still open after loading again", !folded() && $("more-fold").getAttribute("aria-expanded") === "true");
done();
