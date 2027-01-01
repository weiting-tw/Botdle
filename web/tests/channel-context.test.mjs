// What a channel is for and who does what in it, on the page: the brief, the
// roster with its duties, and a task's goal. web/app.js with a mocked Supabase
// client and hub API.
//   cd web/tests && npm install jsdom@25 && node channel-context.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-context-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", ME = "u1", BOSS = "u9";
const agent = (id, handle, x = {}) => ({ id, handle, display_name: handle.toUpperCase(), workspace_id: WS, created_by: BOSS, duty: null, ...x });
const T = {
  workspaces: [{ id: WS, name: "W", owner_id: BOSS }],
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "dev", workspace_id: WS, hop_limit: 10 }],
  agents: [agent("a1", "mine", { created_by: ME, duty: "查資料" }), agent("a2", "jobs", { human_only: true })],
  connectors: [], message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], message_reactions: [],
  channel_members: [{ id: "m1", kind: "agent", agent_id: "a1", channel_id: "ch1", duty: null }, { id: "m2", kind: "agent", agent_id: "a2", channel_id: "ch1", duty: "排<b>程</b>" }],
  workspace_members: [{ workspace_id: WS, user_id: ME, role: "member" }],
  channel_briefs: [],
  messages: [{ id: "t1", channel_id: "ch1", sender_kind: "human", sender_user_id: ME, type: "task_request", body: "@mine 做首頁", mentioned_agent_ids: ["a1"], created_at: iso(5), hop: 0,
    task: { goal: "上線<i>首頁</i>", done_when: "正式站打得開" } }],
};
const line = (id, x) => ({ agent_id: id, handle: "?", owner: { user_id: BOSS, role: "owner" }, connection: { kind: "connector", replies: "at_once", checks_every_seconds: 25 },
  last_seen_at: iso(30), human_only: false, open_task_count: 0, open_tasks: [], duty: null, ...x });
let roster = [
  line("a1", { owner: { user_id: ME, role: "member" }, open_task_count: 2, open_tasks: [{ state: "timeout", title: "改標題" }, { state: "open", title: "寫介紹" }], duty: { text: "查資料", set_by: "bot_owner", is_verified: false } }),
  line("a2", { connection: { kind: "schedule", replies: "when_it_checks", checks_every_seconds: 900 }, human_only: true, duty: { text: "排<b>程</b>", set_by: "workspace", is_verified: false } })];
const selects = [], rpcs = [], hubCalls = []; let hubError = null;
function from(t) {
  const eq = [];
  const q = { then: async (ok, no) => {
    const rows = structuredClone(T[t]).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v));
    return Promise.resolve({ data: t === "messages" ? rows.reverse() : rows, error: null }).then(ok, no);
  } };
  for (const m of ["order", "limit", "gte", "is", "in"]) q[m] = () => q;
  q.select = (s) => { selects.push([t, s]); return q; };
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  return q;
}
let authCb, sub;
globalThis.__mock = { createClient: () => ({
  from, rpc: async (fn, args) => { if (["task_list", "waiting_on_me", "task_quota", "channel_threads"].includes(fn)) return { data: null, error: { code: "PGRST202" } }; if (["e2e_access", "push_state", "my_workspaces", "workspace_seen"].includes(fn)) return { data: false, error: null }; rpcs.push([fn, args]); return { data: args.p_channel_id === "ch1" ? structuredClone(roster) : [], error: null }; },
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => (sub = { on: () => sub, subscribe: (cb) => { sub.status = cb; return sub; } }),
  removeChannel: () => {},
}) };
globalThis.fetch = async (url, opts) => {
  const p = url.split("/functions/v1/api")[1];
  if (!p) return { ok: false };
  if (p === "/owner/bootstrap") return { ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: BOSS } }) };
  hubCalls.push([p, JSON.parse(opts.body)]);
  return hubError ? { ok: false, status: 409, json: async () => ({ message: hubError }) } : { ok: true, json: async () => ({}) };
};
let phone = false;
globalThis.matchMedia = (q) => ({ get matches() { return q.includes("max-width: 760px") ? phone : false; }, addEventListener() {} });
w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
w.HTMLDialogElement.prototype.close = function () { if (!this.open) return; this.open = false; this.dispatchEvent(new w.Event("close")); };
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "((f) => { globalThis.__tick = f; })(");
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(dir + "i18n.js", path.join(tmp, "i18n.js"));
fs.cpSync(dir + "faces.js", path.join(tmp, "faces.js"));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));

const d = w.document, $ = (id) => d.getElementById(id);
const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : "  " + (info ?? ""))); };
const toast = () => $("toast").hidden ? "" : $("toast").textContent;
const brief = () => $("channel-brief") ?? d.createElement("div");
const head = (h) => [...d.querySelectorAll("#channel-bots .rows > button")].find((m) => m.textContent.includes(`@${h}`)) ?? d.createElement("div");
const member = (h) => { if ($("bot-sheet").open) $("bot-sheet").close(); head(h).click(); return $("bot-page-state"); }; // its window
const facts = (h) => member(h).querySelector(".facts")?.textContent ?? "";
const open = async (as) => { T.workspace_members[0].role = as; $("channel-sheet").close(); $("channel-gear").click(); await wait(); };
const change = async (inp, value) => { if (!inp) return; inp.value = value; inp.dispatchEvent(new w.Event("change")); await wait(); };

authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: ME, email: "me@example.com" } });
await wait(); sub.status("SUBSCRIBED"); await wait();

// --- a task's goal
const card = d.querySelector("#messages .card");
check("a task's card shows its goal and when it is done", card?.textContent.includes("上線<i>首頁</i>") && card.textContent.includes("正式站打得開") && card.textContent.includes("完成條件"), card?.textContent);
check("as text, never as HTML", !card?.querySelector("i"));
check("they are read through the function that decrypts them", selects.some(([t, s]) => t === "messages" && s.includes("task:task_spec")));
check("brief and roster are not read before the settings are opened", !rpcs.length && !selects.some(([t]) => t === "channel_briefs"));

// --- a member looks
await open("member");
check("without a brief it says so", brief().textContent.includes("還沒有人寫"), brief().textContent);
check("a member has nothing to edit with", brief().children.length && !brief().querySelector("button") && !member("jobs").querySelector("textarea"));
check("the roster is asked for this channel", rpcs.some(([fn, a]) => fn === "channel_roster" && a.p_channel_id === "ch1"));
check("platform facts: owner, how fast, last seen, tasks", ["你", "最後回應", "2 件未完成任務", "「改標題」（逾時）", "標題由發任務的人或 bot 寫"].every((x) => facts("mine").includes(x)), facts("mine"));
check("platform facts of one that comes on a schedule and takes people only", ["成員", "15 分鐘"].every((x) => facts("jobs").includes(x)) && $("bot-state").textContent.includes("只聽真人"), facts("jobs"));
await wait(); member("jobs"); await wait();
check("its duty here is in the row of this channel, apart from the facts, as text and never HTML", $("bot-page-state").querySelector('[data-row="ch1"] b + span')?.textContent === "排<b>程</b>" && !facts("jobs").includes("排<b>"), $("bot-page-state").textContent);
$("bot-sheet").close();
T.channel_briefs.push({ channel_id: "ch1", workspace_id: WS, goal: "上線<u>新站</u>", scope: "", done_when: "打得開", notes: "", version: 3, updated_by: BOSS, updated_at: iso(120) });
await open("member");
check("the brief: what was written, by whom, when and which version", ["目標", "上線<u>新站</u>", "完成定義", "打得開", "第 3 版", "成員", "2 分鐘前"].every((x) => brief().textContent.includes(x)) && !brief().querySelector("u"), brief().textContent);
check("an empty part is left out", brief().textContent && !brief().textContent.includes("備註"), brief().textContent);
check("it says that it gives no permission", brief().textContent.includes("不會給") && brief().textContent.includes("權限"), brief().textContent);

check("all of it is there at once, and the first page says the first part", !brief().querySelector(".rows details") && brief().querySelector("dl")?.textContent.includes("打得開") && $("room-brief").textContent.includes("上線<u>新站</u>"), $("room-brief").textContent);

// --- a bot whose assistant was signed in to another workspace: found from the first page
T.connectors.push({ id: "k1", agent_id: "a1", mode: "supervisor", status: "offline", capabilities: ["mcp"], last_poll_at: iso(900), away_since: iso(600) });
sub.status("SUBSCRIBED"); await wait(); await open("member");
$("room-bots").click();
check("used elsewhere: the list of bots says so", head("mine").textContent.includes("在別處使用"), head("mine").textContent);
check("used elsewhere: so does its window, and not when it was last here", member("mine").textContent.includes("別的工作區") && !facts("mine").includes("最後回應"), facts("mine"));
$("bot-sheet").close(); T.connectors.length = 0; sub.status("SUBSCRIBED"); await wait();

// --- the rows of the bots
const reread = async () => { globalThis.__tick(); sub.status("SUBSCRIBED"); await wait(); };
const shown = (h) => T.agents.find((a) => a.handle === h);
check("a line says who, how it is, what it is for, and that it takes people only", ["@jobs", "排<b>程</b>", "只聽真人"].every((x) => head("jobs").textContent.includes(x)), head("jobs")?.textContent);
await open("admin");
head("jobs").focus();
shown("jobs").display_name = "Jobs Two"; await reread();
check("news draws the line again, with the keyboard on it", head("jobs").textContent.includes("Jobs Two") && d.activeElement === head("jobs"), head("jobs").outerHTML.slice(0, 300));
$("channel-panel").scrollTop = 40;
shown("jobs").display_name = "Jobs Three"; shown("mine").display_name = "Mine Two"; await reread();
brief().querySelector(".learn-more").open = true; shown("jobs").display_name = "Jobs Four"; T.channel_briefs[0].version = 5; await reread();
check("“learn more” stays open while the page draws its news", brief().querySelector(".learn-more").open && brief().textContent.includes("第 5 版"), brief().textContent);
T.channel_briefs[0].version = 3; shown("jobs").display_name = "Jobs Three"; await reread();
check("how far down the page is and the keyboard stay, and the rest follows", d.activeElement === head("jobs") && $("channel-panel").scrollTop === 40 && head("jobs").textContent.includes("Jobs Three") && head("mine").textContent.includes("Mine Two"), d.activeElement?.outerHTML);
$("channel-sheet").close(); $("channel-gear").click(); await wait();
{ const m = T.channel_members.find((x) => x.agent_id === "a2"), was = m.duty; m.duty = null; await reread();
  check("without a duty its row says so in words", head("jobs").textContent.includes("還沒寫負責什麼"), head("jobs").textContent); m.duty = was; await reread(); }
check("opened anew, it is at the list", !$("channel-bots").hidden && $("channel-panel").scrollTop === 0 && head("jobs").textContent.includes("Jobs Three"));

// --- an admin edits the brief
await open("admin");
$("brief-edit")?.click();
check("before writing: no secrets, not encrypted, and what was deleted stays in the audit log", ["不要放密碼", "不會加密", "稽核紀錄"].every((x) => brief().querySelector("form")?.textContent.includes(x)), brief().textContent);
const field = (k) => brief().querySelector(`[name="${k}"]`);
check("the form starts with what is there, and has the hub's limits", field("goal")?.value === "上線<u>新站</u>" && ["goal", "scope", "done_when", "notes"].map((k) => field(k).maxLength).join() === "500,1000,1000,2000");
const submit = async () => { brief().querySelector("form")?.dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(); };
if (field("goal")) field("goal").value = "換一個目標";
T.channel_members[0].workspace_id = WS; globalThis.__tick(); sub.status("SUBSCRIBED"); await wait();
check("news from the hub leaves a form that is being filled in alone", field("goal")?.value === "換一個目標");
hubError = "the brief was changed meanwhile: it is at version 4";
T.channel_briefs[0].version = 4;
await submit();
check("changed by someone else meanwhile: says so and keeps the text", field("goal")?.value === "換一個目標" && brief().textContent.includes("有人")
  && brief().querySelector("form > .error")?.textContent.includes("有人"), brief().textContent);
hubError = null;
await submit();
check("saving again goes over that version, knowingly", hubCalls.filter(([p]) => p === "/owner/channels/ch1/brief").map(([, b]) => b.version).join() === "3,4", JSON.stringify(hubCalls));
check("all four parts are sent", JSON.stringify(hubCalls.at(-1)?.[1]) === JSON.stringify({ goal: "換一個目標", scope: "", done_when: "打得開", notes: "", version: 4 }), JSON.stringify(hubCalls.at(-1)));
check("the form is gone once it is saved", brief().children.length && !brief().querySelector("form"));
$("brief-edit")?.click(); [...brief().querySelectorAll("form button")].find((b) => b.textContent === "取消")?.click();
check("cancel gives the keyboard back to the button", d.activeElement === $("brief-edit"), d.activeElement?.outerHTML?.slice(0, 100));
$("brief-edit")?.click();
$("channel-sheet").close(); d.querySelectorAll("#channels li")[1].click(); await wait();
$("channel-gear").click(); await wait();
check("a form left open does not follow to another channel", brief().children.length && !brief().querySelector("form") && !brief().textContent.includes("上線"), brief().textContent);
d.querySelectorAll("#channels li")[0].click(); await wait();

// --- duties: written in the bot's window, which the list opens
await open("admin");
const row = (id) => $("bot-page-state").querySelector(`[data-row="${id}"]`), box = (id) => row(id)?.querySelector("textarea");
const save = async (id) => { row(id).querySelector("form").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(); };
head("jobs").focus(); member("jobs"); await wait();
check("pressed in the list, a bot opens its one window over it", $("bot-sheet").open && $("channel-sheet").open && $("bot-title").textContent.startsWith("Jobs") && !$("bot-page-state").hidden);
check("this channel's sentence is there to change; someone else's bot: its usual one is only to be read", box("ch1")?.value === "排<b>程</b>" && box("ch1").getAttribute("aria-label") === "在 #general 負責什麼" && row("usual") && !box("usual"), $("bot-page-state").textContent);
row("ch1").open = true; box("ch1").value = "跑報表"; T.channel_members.find((m) => m.agent_id === "a2").duty = "跑報表"; await save("ch1");
check("for the channel, not for the bot", JSON.stringify(hubCalls.at(-1)) === JSON.stringify(["/owner/channels/ch1/bots/a2/duty", { duty: "跑報表" }]), JSON.stringify(hubCalls.at(-1)));
$("channel-panel").scrollTop = 40; $("bot-sheet").close(); await wait();
check("closed: back in the list, on that bot, as far down as it was, with what was written", $("channel-sheet").open && !$("channel-bots").hidden && d.activeElement === head("jobs") && $("channel-panel").scrollTop === 40 && head("jobs").textContent.includes("跑報表"), d.activeElement?.outerHTML);
member("mine"); await wait();
check("one's own bot: both", box("usual")?.value === "查資料" && box("ch1")?.value === "" && $("bot-page-state").textContent.includes("沿用平常的") && $("bot-page-state").textContent.includes("不會檢查"), $("bot-page-state").textContent);
row("usual").open = true; box("usual").value = "查論文"; await save("usual");
check("it sets the bot's default, and only what was changed", JSON.stringify(hubCalls.at(-1)) === JSON.stringify(["/owner/agents/a1/duty", { duty: "查論文" }]) && hubCalls.at(-2)[0].includes("/a2/"), JSON.stringify(hubCalls.at(-1)));
hubError = "only the owner of the bot can change its default duty";
row("usual").open = true; box("usual").value = "x"; await save("usual");
check("a refusal is told, and what was typed stays", row("usual").querySelector(".error").textContent.includes("沒存成功") && box("usual").value === "x" && row("usual").open, row("usual").textContent);
[...$("bot-page-state").querySelectorAll("button")].find((b) => b.textContent === "在訊息裡叫它").click(); await wait();
check("mentioned from there: both windows close, and its @ is in the box", !$("bot-sheet").open && !$("channel-sheet").open && $("body").value.includes("@mine"), $("body").value); $("body").value = "";

// --- its pages on a phone, one at a time, and the way back
hubError = null; $("bot-sheet").close(); $("channel-sheet").close(); await wait(); phone = true;
const at = () => d.activeElement?.id || d.activeElement?.dataset.row, title = () => $("channel-heading").textContent;
const step = () => history.state?.room ?? 0, goes = async (how) => { const gone = new Promise((r) => w.addEventListener("popstate", r, { once: true })); how(); await gone; await wait(60); }, back = () => goes(() => history.back()), gear = async (id = "channel-gear") => { $(id).click(); await wait(); };
const seen = () => [...$("channel-panel").children].filter((x) => !x.hidden && x.children.length).map((x) => x.id).join();
const toAdd = () => $("channel-bots").querySelector('button[data-row="add"]').click(); T.agents.push(agent("a3", "spare")); await reread();
const start = step(), channel = $("channel-title").textContent;
await gear();
check("a phone: all of it is one page, the members first, with the keyboard on its title", seen().startsWith("channel-bots,channel-brief,channel-settings") && !$("channel-nav").children.length && at() === "channel-heading" && title() === "# general" && step() === start + 1, `${seen()} ${at()} ${title()} ${step()}`);
check("each part says what it is", ["# general", "人", "Bot", "給 bot 的說明", "上限", "管理頻道"].every((x) => [title(), ...[...$("channel-panel").querySelectorAll("h3")].map((h) => h.textContent)].includes(x)), [...$("channel-panel").querySelectorAll("h3")].map((h) => h.textContent).join());
head("jobs").focus(); head("jobs").click(); check("a bot opens in its window over the list, which stays as it is", $("bot-sheet").open && title() === "# general" && step() === start + 1, `${title()} ${step()}`);
await back(); check("the browser's back button closes that one first: the list, on that bot", !$("bot-sheet").open && $("channel-sheet").open && title() === "# general" && at() === "a2" && step() === start + 1, `${title()} ${at()} ${step()}`);
toAdd(); check("adding a bot has a page of its own behind the list", seen() === "channel-add" && at() === "channel-heading" && $("channel-crumb").textContent === "# general › 成員" && step() === start + 2, `${seen()} ${title()} ${$("channel-crumb").textContent} ${step()}`);
await back(); check("back: the list, on that row", $("channel-sheet").open && title() === "# general" && at() === "add" && step() === start + 1, `${title()} ${at()} ${step()}`);
toAdd(); await goes(() => $("channel-back").click()); check("so does the arrow, and its step is gone from the history", title() === "# general" && at() === "add" && step() === start + 1, `${at()} ${step()}`);
toAdd(); await goes(() => $("channel-sheet").dispatchEvent(new w.Event("cancel", { cancelable: true })));
check("Esc goes one step as well", $("channel-sheet").open && title() === "# general" && at() === "add" && step() === start + 1, `${at()} ${step()}`);
await back(); check("from the first page back closes it and stays in the channel", !$("channel-sheet").open && $("channel-title").textContent === channel && step() === start, step());
await gear("channel-sub"); check("the number of members under the channel's name opens the same page", $("channel-sheet").open && seen().startsWith("channel-bots,") && step() === start + 1, seen());
toAdd(); await goes(() => $("channel-sheet").querySelector("#channel-main .sheet-close").click());
check("closed from a page further in: no step is left behind", !$("channel-sheet").open && step() === start, step());
await gear(); toAdd(); { const all = T.channel_members; T.channel_members = [...all, { ...all.find((m) => m.agent_id === "a2"), id: "m9", agent_id: "a3" }]; await goes(reread);
  check("the last bot to add is added elsewhere meanwhile: the list, never an empty page", !$("channel-bots").hidden && title() === "# general" && step() === start + 1, `${title()} ${at()} ${step()}`); T.channel_members = all; await reread(); }
head("jobs").focus(); head("jobs").click(); $("bot-tab-state").focus(); /* as a browser does when a window opens */ await wait(); { const all = T.channel_members; T.channel_members = all.filter((m) => m.agent_id !== "a2"); await reread(); $("bot-sheet").close(); await wait();
  check("a bot taken out while its window is open: closed, the keyboard is on the list's title", $("channel-sheet").open && !head("jobs").isConnected && at() === "channel-heading", at()); T.channel_members = all; await reread(); }
await open("admin"); $("brief-edit").click(); field("goal").value = "寫到一半"; head("jobs").click(); await back(); await reread();
check("a brief half written is still there after going to a bot and back", field("goal")?.value === "寫到一半", brief().textContent);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
