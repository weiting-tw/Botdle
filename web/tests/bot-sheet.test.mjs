// The page of one bot (renderBotSheet): the title row, the buttons, what is said
// about it, and deleting it. web/app.js with a mocked Supabase client and hub API.
//   cd web/tests && npm install jsdom@25 && node bot-sheet.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-sheet-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const conn = (id, agent_id, x) => ({ id, agent_id, workspace_id: "ws1", status: "online", mode: "polling", version: "botdle-py/0.10.0", capabilities: [], ...x });
const WS = "ws1", ME = "u1", BOSS = "u9", ANN = "u5", LEFT = "u7";
const agent = (id, handle, x = {}) => ({ id, handle, display_name: handle.toUpperCase(), workspace_id: WS, created_by: BOSS, duty: null, ...x });
const said = (id, x, ago) => ({ id, channel_id: "ch1", type: "text", body: `hello ${id}`, created_at: iso(ago), hop: 0, ...x });
const human = (id, u, ago) => said(id, { sender_kind: "human", sender_user_id: u }, ago);
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }],
  agents: [agent("a1", "scout", { human_only: true }), agent("a2", "coder", { created_by: ME }), agent("a3", "gone", { created_by: ME }), agent("a4", "auth", { created_by: ME }), agent("a5", "quiet", { created_by: ME })],
  connectors: [conn("k2", "a2", { last_poll_at: iso(5) }), conn("k3", "a3", { status: "revoked", last_poll_at: iso(900) }),
    conn("k4", "a4", { last_poll_at: iso(5), self_status: "model_auth_failed" }), conn("k5", "a5", { last_poll_at: iso(9000) })], message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], channel_briefs: [],
  channel_members: [{ id: "m1", kind: "agent", agent_id: "a1", channel_id: "ch1" }, { id: "m2", kind: "agent", agent_id: "a2", channel_id: "ch1" }],
  workspace_members: [{ workspace_id: WS, user_id: ME, role: "admin", display_name: null }, { workspace_id: WS, user_id: BOSS, role: "owner", display_name: "<i>Boss</i>" },
    { workspace_id: WS, user_id: ANN, role: "member", display_name: null }],
  messages: [human("h1", ME, 900), human("h2", BOSS, 800), human("h3", ANN, 700), human("h4", LEFT, 600), said("b1", { sender_kind: "agent", sender_agent_id: "a2" }, 500)],
};
const hubCalls = []; let hubError = null, broken = false;
function from(t) {
  const eq = [];
  const q = { then: (ok, no) => {
    if (broken && t === "workspace_members") return Promise.resolve({ data: null, error: { message: "column display_name does not exist" } }).then(ok, no);
    const rows = structuredClone(T[t]).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v));
    return Promise.resolve({ data: t === "messages" ? rows.reverse() : rows, error: null }).then(ok, no);
  } };
  for (const m of ["select", "order", "limit", "gte", "is", "in"]) q[m] = () => q;
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  return q;
}
let authCb, sub;
globalThis.__mock = { createClient: () => ({
  from, rpc: async (fn) => fn === "task_list" ? { data: null, error: { code: "PGRST202" } } : { data: [], error: null },
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => (sub = { on: () => sub, subscribe: (cb) => { sub.status = cb; return sub; } }),
  removeChannel: () => {},
}) };
globalThis.fetch = async (url, opts) => {
  const p = url.split("/functions/v1/api")[1];
  if (!p) return { ok: false };
  if (p === "/owner/bootstrap") return { ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: BOSS } }) };
  const body = JSON.parse(opts.body);
  if (p !== "/owner/plan") hubCalls.push([p, body]); // the page asks for the plan by itself
  if (hubError) return { ok: false, status: 409, json: async () => ({ message: hubError }) };
  const a = T.agents.find((x) => p === `/owner/agents/${x.id}/face`);
  if (a) a.face = body.face || null;
  return { ok: true, json: async () => ({ face: a?.face ?? null }) };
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
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));

const d = w.document, $ = (id) => d.getElementById(id);
const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : "  " + (info ?? ""))); };
const sheet = $("bot-body"), head = d.querySelector("#bot-sheet > .sheet-head");
const settle = async () => { globalThis.__tick(); sub.status("SUBSCRIBED"); await wait(400); };
const open = async (handle) => { $("bot-sheet").open = false; [...d.querySelectorAll("#bots li.bot")].find((x) => x.textContent.includes(`@${handle}`)).click(); await wait(50); };
const q = (s) => sheet.querySelector(s), page = (x) => $(`bot-page-${x}`), tab = (x) => $(`bot-tab-${x}`), group = () => q(".set-rows"), del = () => [...sheet.querySelectorAll("button.danger")].filter((b) => /刪除這個 bot|Delete this bot/.test(b.textContent));
const css = fs.readFileSync(dir + "style.css", "utf8");

authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: ME, email: "me@example.com" } });
await wait(); sub.status("SUBSCRIBED"); await wait();

await open("coder");
check("the face, the name and the close button share the title row", head.querySelector("#bot-face .face") && head.querySelector("#bot-title")?.textContent === "CODER" && head.querySelector(".sheet-close") && !q(".face"), head.innerHTML);
check("the face the bot's page greets with is found there", $("bot-sheet").querySelector(".bot-hero .face") === head.querySelector(".face"));
check("the state and the @handle are on one row", [...$("bot-state").children].map((x) => x.textContent).join("|") === "在線|@coder", $("bot-state").textContent);
check("the buttons are one group, first in the settings", group() === page("set").firstElementChild && [...group().children].map((b) => `${b.tagName}.${b.className}`).join() === "BUTTON.rename,BUTTON.dress-open", group()?.outerHTML);
check("the first page has the facts", page("state").querySelector(".facts").textContent.includes("最後回應"), page("state").textContent);
check("each a row of one rounded box, 52px high", /\.set-rows \{[^}]*border-radius: 14px/.test(css) && /\.set-rows button \{[^}]*min-height: 52px/.test(css));
check("a connected bot has its connection, and no deleting", q(".manage .conn") && !del().length, sheet.textContent);
await settle();
check("drawn again: still one face, in the title row", $("bot-sheet").querySelectorAll(".face").length === 1 && head.querySelectorAll(".face").length === 1);
q(".rename").click();
check("renaming: the form comes first and the group is hidden", page("set").firstElementChild.matches("form") && /#bot-page-set:has\(form\) > :not\(form\) \{ display: none; \}/.test(css));
q(".rename-form .row button").click();

check("revoking is at the very bottom of the connection, in a box of its own", q(".danger-zone") === page("link").lastElementChild && q(".danger-zone .revoke")?.textContent === "中斷連線" && !q(".manage button"), page("link").innerHTML);

// --- its four pages
const shown = () => ["state", "set", "rights", "link"].filter((x) => !page(x).hidden).join(), key = (k) => { const e = new w.Event("keydown", { bubbles: true, cancelable: true }); e.key = k; d.activeElement.dispatchEvent(e); return e.defaultPrevented; };
const picked = () => [...$("bot-tabs").querySelectorAll('[role=tab][aria-selected="true"]')].map((x) => x.id).join();
await open("coder");
check("it opens on how the bot is", shown() === "state" && picked() === "bot-tab-state");
check("tabs as a screen reader knows them: each names its page, and Tab stops at one", $("bot-tabs").getAttribute("role") === "tablist" && $("bot-tabs").getAttribute("aria-label") && [...$("bot-tabs").children].every((x) => $(x.getAttribute("aria-controls"))?.getAttribute("aria-labelledby") === x.id && x.tabIndex === (x.id === "bot-tab-state" ? 0 : -1)));
tab("set").focus(); tab("set").click();
check("pressing one shows its page only", shown() === "set" && picked() === "bot-tab-set");
check("the arrows go on to the next, and around", key("ArrowRight") && shown() === "rights" && d.activeElement === tab("rights") && key("ArrowRight") && key("ArrowRight") && shown() === "state" && key("ArrowLeft") && shown() === "link" && picked() === "bot-tab-link", shown());
check("Home and End to the first and last", key("Home") && shown() === "state" && key("End") && shown() === "link" && d.activeElement === tab("link"));
q(".danger-zone .revoke").focus(); T.connectors[0].version = "botdle-py/0.11.0"; await settle();
check("news: it stays on that page, drawn anew, with the keyboard where it was", shown() === "link" && page("link").textContent.includes("0.11.0") && d.activeElement === q(".danger-zone .revoke"), d.activeElement.outerHTML);
tab("set").click(); q(".rename").focus(); T.agents[1].display_name = "CODER2"; await settle();
check("also on a row that says something new", shown() === "set" && q(".rename").textContent.includes("CODER2") && d.activeElement === q(".rename"), d.activeElement.outerHTML);
q(".rename").click(); q(".rename-form input").value = "half"; tab("state").click(); T.agents[1].display_name = "CODER"; T.connectors[0].self_status = "busy"; await settle();
check("while a name is half-written the other pages go on", head.querySelector("#bot-title").textContent === "CODER" && $("bot-state").textContent.includes("忙碌"), $("bot-state").textContent);
tab("set").click();
check("and it is still there on coming back", q(".rename-form input")?.value === "half");
q(".rename-form .row button").click();
check("cancel gives the keyboard back to what opened it", !page("set").querySelector("form") && d.activeElement === q(".rename"), d.activeElement.outerHTML);
T.connectors[0].self_status = null;
q(".rename").click(); q(".rename-form input").value = "half"; await open("quiet");
check("a half-written name does not follow to the next bot", !page("set").querySelector("form") && $("bot-title").textContent === "QUIET", page("set").innerHTML);
// Paired anew while the page slept: it reads the old connection gone and the new one there at once.
await open("coder"); tab("link").click();
T.connectors.splice(0, 1, conn("k9", "a2", { last_poll_at: iso(1), version: T.connectors[0].version }), { ...T.connectors[0], status: "revoked" }); await settle();
hubCalls.length = 0; q(".danger-zone .revoke").click(); await wait(50);
check("before revoking, the question says what is lost and that it has to be connected anew", ["立刻連不上", "標成失敗", "得重新接一次"].every((x) => $("ask").textContent.includes(x)), $("ask").textContent);
$("ask-yes").click(); await wait(100);
check("a new connection: revoking takes that one, not the one from before", hubCalls.some(([p]) => p === "/owner/connectors/k9/revoke") && !hubCalls.some(([p]) => p.includes("/k2/")), JSON.stringify(hubCalls));
T.connectors.splice(0, 2, { ...T.connectors[1], status: "online" }); await settle(); hubCalls.length = 0;

// How it connects is said with its connection, by what the connector can do.
const kept = T.connectors[0];
for (const [kind, words, x] of [["installed on a computer", "裝在電腦上", {}], ["built in", "內建", { capabilities: ["hosted"] }], ["by address", "用網址連", { capabilities: ["mcp"], version: "botdle-mcp/1" }], ["on a schedule", "定時來收", { version: "cloud-routine/1" }]]) {
  T.connectors[0] = { ...kept, capabilities: [], ...x }; await settle(); await open("coder");
  check(`a bot ${kind}: its connection says so`, q(".conn .via-line")?.textContent === words, q(".conn")?.textContent);
  check(`a bot ${kind}: ${words === "用網址連" ? "and" : "no word"} that mentions are not answered right away`, q(".manage").textContent.includes("被 @ 通常不會馬上回，自己來看時才回") === (words === "用網址連"), q(".manage").textContent);
}
T.connectors[0] = kept; await settle();

T.workspace_members[0].role = "member"; await settle(); // so far an admin
await open("coder");
check("a plain member's own bot: settings, but no page for its connection", !tab("set").hidden && tab("link").hidden && !q(".conn"));
tab("rights").focus(); tab("rights").click();
check("the arrows leave out what is hidden", key("ArrowRight") && shown() === "state" && key("ArrowLeft") && shown() === "rights", shown());
await open("gone");
check("a plain member's own bot: nothing about deleting, which the hub refuses", !q(".danger-zone") && !del().length, sheet.textContent);
await open("scout");
check("someone else's bot, as a plain member: no group", !group() && !q(".rename"), sheet.textContent);
check("and only the pages with something on them", ["state", "set", "rights", "link"].filter((x) => !tab(x).hidden).join() === "state,rights");
check("that it takes people only is on the state row too", $("bot-state").querySelector(".pill.only")?.textContent === "只聽真人");
T.workspace_members[0].role = "admin"; await settle();

await open("quiet");
check("asleep: said quietly, briefly, with the command", q(".fix.quiet")?.firstElementChild.textContent.startsWith("它的程式停了，或那台電腦睡著了。") && q(".fix.quiet code")?.textContent === "sh ~/.botdle/run-quiet.sh", sheet.textContent);
const kinds = () => q(".fix .start-kinds"), codes = (at = q(".fix")) => [...at.querySelectorAll("code")].map((x) => x.textContent), line = (how) => `~/.local/bin/botdle run --profile quiet ${how}`;
const kindTab = (kind) => q(`.fix .seg [data-kind="${kind}"]`), kindOn = () => [...q(".fix").querySelectorAll('.seg [aria-pressed="true"]')].map((x) => x.dataset.kind).join();
check("its script may not know the kind (connect only): the line that does is under it, folded, for Claude Code first", kinds() && !kinds().open && codes(kinds()).join("|") === line("--claude") && kindOn() === "claude", q(".fix").outerHTML);
kinds().open = true; await wait(20); T.connectors.find((c) => c.id === "k5").last_poll_at = iso(9100); await settle();
check("open, it stays open when news comes", kinds().open);
check("a flag is never cut in two at the end of a line", [...q(".fix").querySelectorAll(".flag")].some((x) => x.textContent === "--claude") && /\.cmd \.flag \{ white-space: nowrap; \}/.test(css));
kindTab("hermes").focus(); kindTab("hermes").click();
check("Hermes: only its own line", codes(kinds()).join("|") === line("--hermes") && kindOn() === "hermes", codes().join(" | "));
T.connectors.find((c) => c.id === "k5").last_poll_at = iso(9200); await settle();
check("news comes: it stays picked, and the keyboard stays on it", codes(kinds()).join("|") === line("--hermes") && kindOn() === "hermes" && d.activeElement === kindTab("hermes"), d.activeElement?.outerHTML);
kindTab("other").click();
check("other: your own command, and Echo", codes(kinds()).join("|") === [line('--command "你的 bot 指令"'), line("--echo")].join("|") && q(".fix").textContent.includes("引號裡換成你的指令"), codes().join(" | "));
kindTab("claude").click();
for (const [what, capabilities, first, more] of [
  ["Windows", ["os:windows", "update_manual:platform"], "botdle run --profile quiet", 1], ["Windows, which says only that", ["os:windows"], "botdle run --profile quiet", 1],
  ["a git checkout", ["os:linux", "auto_update:git"], "botdle run --profile quiet", 1], ["started by connect", ["os:macos", "update_manual:connect"], "botdle run --profile quiet", 1],
  ["pair --claude, which saved its kind", ["os:linux", "claude"], "botdle run --profile quiet", 0]]) {
  Object.assign(T.connectors.find((c) => c.id === "k5"), { capabilities, last_poll_at: iso(9000) }); await settle();
  check(`${what}: nothing about files that install.sh makes`, codes()[0] === first && codes().length === 1 + more && !q(".fix").textContent.includes("~/."), codes().join(" | "));
}
Object.assign(T.connectors.find((c) => c.id === "k5"), { capabilities: [], last_poll_at: null }); await settle();
const about = () => q(".fix .learn-more");
check("it never ran: pick its kind, and one line", codes().join("|") === line("--claude") && !kinds() && kindOn() === "claude" && q(".fix").firstElementChild.textContent.includes("哪一種"), q(".fix").textContent);
check("what to do without that file is one press away", about() && !about().open && about().textContent.includes("找不到 ~/.local/bin/botdle？"), q(".fix").textContent);
about().open = true; await wait(20); T.connectors.find((c) => c.id === "k5").status = "active"; T.agents.find((a) => a.handle === "quiet").display_name = "Quiet 2"; await settle();
check("and it stays open when news comes", about().open);
Object.assign(T.connectors.find((c) => c.id === "k5"), { last_poll_at: iso(9000) }); await settle();
check("the quiet box is grey, the other stays yellow", /\.fix\.quiet \{ background: var\(--mist\); \}/.test(css) && /\.fix \{[^}]*var\(--warn-soft\)/.test(css));
await open("auth");
check("its model key stopped working: that one stays yellow", q(".fix") && !q(".fix").classList.contains("quiet"), q(".fix")?.outerHTML);

await open("gone");
const zone = () => q(".danger-zone");
check("revoked: deleting is in the last part of the page, once", zone() === page("link").lastElementChild && del().length === 1 && zone().contains(del()[0]), sheet.innerHTML);
check("under its title, with what it does", zone().querySelector("h3").textContent === "危險區" && zone().textContent.includes("它會離開所有頻道"));
check("no connection part, and the box only says how to bring it back", !q(".manage") && q(".fix.quiet").textContent === "要再用它：裝在電腦上的，到「新增 bot」用同一個 @名字 拿新的連線碼；用網址連的，從那個 AI 助理重新登入。", sheet.textContent);
del()[0].click(); await wait(50);
check("it asks first", $("ask").open && $("ask-title").textContent.includes("@gone") && !hubCalls.length);
$("ask-no").click(); await wait(100);
check("cancel: nothing is sent", !hubCalls.length && $("bot-sheet").open);

const { setLang } = await import(path.join(tmp, "i18n.js"));
setLang("en"); await wait(100);
await open("gone");
check("in English", zone().querySelector("h3").textContent === "Danger zone" && del()[0].textContent === "Delete this bot" && q(".fix.quiet").textContent === "To use it again: if it runs on a computer, get a new connect code in “Add a bot” with the same @name. If it was connected with an address, sign in again from that AI assistant.", sheet.textContent);
await open("quiet");
check("the short words in English", q(".fix.quiet").firstElementChild.textContent === "Its program stopped, or its computer is asleep. Restart it there (if you started it with a line of your own, use that one):", sheet.textContent);

T.agents.push(agent("a6", "never", { created_by: ME })); await settle();
await open("never");
check("never connected: what to send it, and deleting at the bottom", q(".fix.quiet").textContent === "Send it the message from “Add a bot” to connect it." && zone() === page("link").lastElementChild && del().length === 1, sheet.textContent);

// Its assistant now uses another workspace: nobody's program stopped, and nothing here says which workspace.
setLang("zh-Hant");
T.agents.push(agent("a7", "moved", { created_by: ME }), agent("a8", "theirs"));
const moved = (id, agent_id) => conn(id, agent_id, { capabilities: ["mcp"], version: null, status: "offline", last_poll_at: iso(900), away_since: iso(600) });
T.connectors.push(moved("k7", "a7"), moved("k8", "a8"));
T.channel_members.push({ id: "m7", kind: "agent", agent_id: "a7", channel_id: "ch1" }, { id: "m8", kind: "agent", agent_id: "a8", channel_id: "ch1" });
T.messages.push({ ...human("h9", ME, 100), body: "@moved @theirs 早" });
for (const [id, k] of [[1, "7"], [2, "8"]]) T.message_state_log.push({ id, message_id: "h9", channel_id: "ch1", connector_id: `k${k}`, state: "dispatched", detail: { agent_id: `a${k}` }, at: iso(100) });
T.delivery_events = [{ id: "d7", connector_id: "k7", state: "dispatched" }];
await settle(); $("bot-sheet").open = false; await settle();
const side = (handle) => [...d.querySelectorAll("#bots li.bot")].find((x) => x.textContent.includes(`@${handle}`));
check("away: a short label in the side bar, with no sign that something is wrong", side("moved").querySelector(".bot-sub").textContent.startsWith("在別處使用") && !side("moved").querySelector(".more.wrong, .bot-sub.bad, .bot-sub.warn, .dot.bad, .dot.warn, .dot.off"), side("moved").outerHTML);
await open("moved");
check("away, to its owner: how to switch it back, what is kept, and nothing that does not apply", q(".fix.quiet").textContent === "已改到別的工作區使用。要換回來，從那個 AI 助理重新登入，選這個工作區。等著的訊息會留到換回來。"
  && q(".facts").textContent.includes("有 1 則等它來收") && !/用網址連的|上次|最後回應|不定時/.test(page("state").textContent) && $("bot-state").textContent.startsWith("在別處使用"), page("state").textContent);
check("away: it can still be disconnected", q(".danger-zone .revoke"));
await open("theirs");
check("away, to anyone else: that it takes nothing from here until switched back", q(".fix.quiet").textContent === "已改到別的工作區使用，現在不收這裡的訊息，換回來才會繼續。", page("state").textContent);
const lines = [...d.querySelectorAll("#messages .chain .target.away")];
check("under the message: it gets it once switched back, not stuck and not 'now and then'", lines.length === 2 && lines.every((x) => x.querySelector("summary").textContent.includes("已改到別的工作區使用，換回來才會收到") && !x.matches(".stuck, .fail"))
  && lines.filter((x) => x.textContent.includes("重新登入")).length === 1 && !/不定時|重新啟動|自己來/.test($("messages").textContent), $("messages").innerHTML);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
