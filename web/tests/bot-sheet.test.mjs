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
  for (const m of ["select", "order", "limit", "gte", "in"]) q[m] = () => q;
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  return q;
}
let authCb, sub;
globalThis.__mock = { createClient: () => ({
  from, rpc: async () => ({ data: [], error: null }),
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
const q = (s) => sheet.querySelector(s), group = () => q(".hero-acts"), del = () => [...sheet.querySelectorAll("button.danger")].filter((b) => /刪除這個 bot|Delete this bot/.test(b.textContent));
const css = fs.readFileSync(dir + "style.css", "utf8");

authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: ME, email: "me@example.com" } });
await wait(); sub.status("SUBSCRIBED"); await wait();

await open("coder");
check("the face, the name and the close button share the title row", head.querySelector("#bot-face .face") && head.querySelector("#bot-title")?.textContent === "CODER" && head.querySelector(".sheet-close") && !q(".face"), head.innerHTML);
check("the face the bot's page greets with is found there", $("bot-sheet").querySelector(".bot-hero .face") === head.querySelector(".face"));
check("the state and the @handle are on one row", [...$("bot-state").children].map((x) => x.textContent).join("|") === "在線|@coder", $("bot-state").textContent);
check("the buttons are one group, first in the page", group() === sheet.firstElementChild && [...group().children].map((b) => `${b.tagName}.${b.className}`).join() === "BUTTON.rename,BUTTON.dress-open", group()?.outerHTML);
check("then one line of facts", group().nextElementSibling.matches(".muted.small") && group().nextElementSibling.textContent.includes("最後回應"), group().nextElementSibling.outerHTML);
check("each a third or half of one rounded box, 44px high", /\.hero-acts \{[^}]*border-radius: 14px/.test(css) && /\.hero-acts button \{[^}]*flex: 1 1 0;[^}]*min-height: 44px/.test(css));
check("a connected bot has its connection, and no deleting", q(".manage .conn") && !q(".danger-zone") && !del().length, sheet.textContent);
await settle();
check("drawn again: still one face, in the title row", $("bot-sheet").querySelectorAll(".face").length === 1 && head.querySelectorAll(".face").length === 1);
q(".rename").click();
check("renaming: the form comes first and the group is hidden", sheet.firstElementChild.matches("form") && /#bot-body:has\(form\) \.hero-acts \{ display: none; \}/.test(css));
q("form .row button").click();

T.workspace_members[0].role = "member"; await settle(); // so far an admin
await open("gone");
check("a plain member's own bot: nothing about deleting, which the hub refuses", !q(".danger-zone") && !del().length, sheet.textContent);
await open("scout");
check("someone else's bot, as a plain member: no group", !group() && !q(".rename"), sheet.textContent);
check("that it takes people only is on the state row too", $("bot-state").querySelector(".pill.only")?.textContent === "只聽真人");
T.workspace_members[0].role = "admin"; await settle();

await open("quiet");
check("asleep: said quietly, briefly, with the command", q(".fix.quiet")?.firstElementChild.textContent === "它的程式停了，或那台電腦睡著了。重新啟動：" && q(".fix.quiet code")?.textContent === "botdle run --profile quiet", sheet.textContent);
check("the quiet box is grey, the other stays yellow", /\.fix\.quiet \{ background: var\(--mist\); \}/.test(css) && /\.fix \{[^}]*var\(--warn-soft\)/.test(css));
await open("auth");
check("its model key stopped working: that one stays yellow", q(".fix") && !q(".fix").classList.contains("quiet"), q(".fix")?.outerHTML);

await open("gone");
const zone = () => q(".danger-zone");
check("revoked: deleting is in the last part of the page, once", zone() === sheet.lastElementChild && del().length === 1 && zone().contains(del()[0]), sheet.innerHTML);
check("under its title, with what it does", zone().querySelector("h3").textContent === "危險區" && zone().textContent.includes("它會離開所有頻道"));
check("no connection part, and the box only says how to bring it back", !q(".manage") && q(".fix.quiet").textContent === "要再用它，到「新增 bot」用同一個 @名字 拿新的連線碼。", sheet.textContent);
del()[0].click(); await wait(50);
check("it asks first", $("ask").open && $("ask-title").textContent.includes("@gone") && !hubCalls.length);
$("ask-no").click(); await wait(100);
check("cancel: nothing is sent", !hubCalls.length && $("bot-sheet").open);

const { setLang } = await import(path.join(tmp, "i18n.js") + fs.readFileSync(dir + "app.js", "utf8").match(/\.\/i18n\.js(\?v=\d+)/)[1]);
setLang("en"); await wait(100);
await open("gone");
check("in English", zone().querySelector("h3").textContent === "Danger zone" && del()[0].textContent === "Delete this bot" && q(".fix.quiet").textContent === "To use it again, get a new connect code in “Add a bot” with the same @name.", sheet.textContent);
await open("quiet");
check("the short words in English", q(".fix.quiet").firstElementChild.textContent === "Its program stopped, or its computer is asleep. Restart it:", sheet.textContent);

T.agents.push(agent("a6", "never", { created_by: ME })); await settle();
await open("never");
check("never connected: what to send it, and deleting at the bottom", q(".fix.quiet").textContent === "Send it the message from “Add a bot” to connect it." && zone() === sheet.lastElementChild && del().length === 1, sheet.textContent);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
