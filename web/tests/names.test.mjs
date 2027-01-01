// Change your own name and a bot's name, and see them on the page:
// web/app.js with a mocked Supabase client and hub API.
//   cd web/tests && npm install jsdom@25 && node names.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-names-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", ME = "u1", BOSS = "u9", ANN = "u5", LEFT = "u7";
const agent = (id, handle, x = {}) => ({ id, handle, display_name: handle.toUpperCase(), workspace_id: WS, created_by: BOSS, duty: null, ...x });
const said = (id, x, ago) => ({ id, channel_id: "ch1", type: "text", body: `hello ${id}`, created_at: iso(ago), hop: 0, ...x });
const human = (id, u, ago) => said(id, { sender_kind: "human", sender_user_id: u }, ago);
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }],
  agents: [agent("a1", "scout"), agent("a2", "coder", { created_by: ME })],
  connectors: [], message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], channel_briefs: [],
  channel_members: [{ id: "m1", kind: "agent", agent_id: "a1", channel_id: "ch1" }, { id: "m2", kind: "agent", agent_id: "a2", channel_id: "ch1" }],
  workspace_members: [{ workspace_id: WS, user_id: ME, role: "member", display_name: null }, { workspace_id: WS, user_id: BOSS, role: "owner", display_name: "<i>Boss</i>" },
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
  const body = JSON.parse(opts.body), name = body.name?.trim() || null;
  hubCalls.push([p, body]);
  if (hubError) return { ok: false, status: 409, json: async () => ({ message: hubError }) };
  if (p === "/owner/me/name") T.workspace_members[0].display_name = name;
  const a = T.agents.find((x) => p === `/owner/agents/${x.id}/name`);
  if (a) a.display_name = name;
  return { ok: true, json: async () => ({ display_name: name }) };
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
const li = (id) => [...d.querySelectorAll("#messages li")].find((x) => x.dataset.id === id);
const who = (id) => li(id)?.querySelector(".msg-head .who")?.textContent, letter = (id) => li(id)?.querySelector(".avatar .person")?.textContent;
const settle = async () => { globalThis.__tick(); sub.status("SUBSCRIBED"); await wait(400); };
const submit = async (f) => { f.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })); await wait(400); };
const sheet = $("bot-body"), form = () => sheet.querySelector("form.rename-form"), pen = () => sheet.querySelector("button.rename");
const openBot = (handle) => { $("bot-sheet").open = false; [...d.querySelectorAll("#bots li.bot")].find((x) => x.textContent.includes(`@${handle}`)).click(); };

broken = true;
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: ME, email: "me@example.com" } });
await wait(); sub.status("SUBSCRIBED"); await wait();
check("a hub without names yet: the page still opens, people are 成員", who("h2") === "成員" && letter("h2") === "人" && $("me-name").textContent === "設定你的名字", who("h2"));
broken = false; await settle();

// --- names of people in the conversation
check("someone with a name shows it, and its first letter", who("h2") === "<i>Boss</i>" && letter("h2") === "<", who("h2"));
check("as text, never as HTML", !li("h2").querySelector(".msg-head i:not(.i)"));
check("someone without one, or who has left, is 成員", who("h3") === "成員" && who("h4") === "成員" && letter("h3") === "人");
check("you are still 你", who("h1") === "你", who("h1"));

// --- your own
check("the menu offers to set yours, and doesn't take the address you signed in with for it", $("me-name").textContent === "設定你的名字" && $("me-line").textContent === "me@example.com" && $("me-mail").textContent === "me@example.com");
$("set-open").click();
check("pressing it opens an empty box", $("settings-sheet").open && $("me-input").value === "");
hubError = "this name is taken in the workspace"; $("me-input").value = "Boss"; await submit($("me-form"));
check("a name that is taken: says so and keeps what was typed", $("settings-sheet").open && $("me-msg").textContent.includes("已經有人或 bot 用這個名字") && $("me-input").value === "Boss" && !$("me-save").disabled, $("me-msg").textContent);
hubError = "this name is kept for Botdle itself"; await submit($("me-form"));
check("so for one that is kept", $("me-msg").textContent.includes("保留給 Botdle"), $("me-msg").textContent);
hubError = "account_deleting: this account is being deleted"; await submit($("me-form"));
check("an account that is being deleted: says so", $("me-msg").textContent.includes("這個帳號正在刪除"), $("me-msg").textContent);
hubError = null; $("me-input").value = " Weiting "; await submit($("me-form"));
check("saved for this workspace, and shown in the menu, with the settings still open", $("settings-sheet").open && $("me-name").textContent === "Weiting" && hubCalls.at(-1)[0] === "/owner/me/name" && hubCalls.at(-1)[1].workspace_id === WS, JSON.stringify(hubCalls.at(-1)));
$("settings-sheet").querySelector(".sheet-close").click(); $("set-open").click();
check("next time the box has it", $("me-input").value === "Weiting" && $("me-msg").textContent === "");
$("me-input").value = ""; await submit($("me-form"));
check("an empty box takes it away", $("me-name").textContent === "設定你的名字" && $("toast").textContent.includes("拿掉"), $("toast").textContent);
T.workspace_members[2].display_name = "Ann"; await settle();
check("someone else's new name comes without a reload, on old messages too", who("h3") === "Ann" && letter("h3") === "A", who("h3"));

// --- a bot's
openBot("scout");
check("a member can't rename the bot of someone else", $("bot-sheet").open && !pen());
openBot("coder");
check("but can rename their own", !!pen());
pen().click();
check("the box has the name it has now, and says that the @ stays", form()?.querySelector("input").value === "CODER" && form().textContent.includes("@coder 不會變"), form()?.textContent);
form().querySelector("input").value = "half typed"; await settle();
check("a refresh leaves it alone", form()?.querySelector("input").value === "half typed");
openBot("scout"); openBot("coder");
check("another bot's page does not keep it", !form() && $("bot-title").textContent === "CODER");
pen().click(); [...form().querySelectorAll("button")].find((b) => b.textContent === "取消").click();
check("cancel puts everything back", !form() && !!pen() && $("bot-title").textContent === "CODER");
pen().click(); hubError = "workspace owner or admin required"; form().querySelector("input").value = "寫程式的"; await submit(form());
check("a refusal is told, what was typed stays", form()?.querySelector(".error").textContent.includes("擁有者和管理員") && form().querySelector("input").value === "寫程式的", form()?.textContent);
hubError = null; await submit(form());
check("saved: the title, the list and old messages have the new name", !form() && $("bot-title").textContent === "寫程式的" && $("bots").textContent.includes("寫程式的") && who("b1") === "寫程式的", who("b1"));
check("its @handle is the same everywhere", li("b1").querySelector(".at").textContent === "@coder" && $("bots").textContent.includes("@coder") && hubCalls.at(-1)[0] === "/owner/agents/a2/name");
T.workspace_members[0].role = "admin"; await settle(); openBot("scout");
check("an admin can rename any bot", !!pen());

// --- the list on the side: names, and the @handle only where a name does not tell
{
  const kind = T.agents[0], list = [["n1", "claude-cmp2", "claude-cmp2"], ["n2", "claude-company", "claude-company"], ["n3", "atlas", "Atlas（家裡）"], ["n4", "helpdesk", "小幫手"], ["n5", "twin-one", "Twin"], ["n6", "twin-two", "twin"], ["n7", "party", "🎉"], ["n8", "relay-desk", "Relay Desk"], ["n9", "beacon", "Beacon 2（辦公室）"], ["n10", "otter-lab", "otterlab"], ["n11", "fern", "小fern"]];
  T.agents = list.map(([id, handle, display_name], i) => ({ ...kind, id, handle, display_name, human_only: id === "n3", created_at: iso(900 - i) })); await settle();
  const row = (id) => $("bots").querySelector(`[data-id="${id}"]`), beside = (id) => row(id).querySelector(".bot-at")?.textContent ?? "";
  check("side: a name that is like the @handle stands alone", ["n1", "n2", "n3"].every((id) => row(id) && !beside(id)), $("bots").textContent);
  check("side: so does one that differs from it in capitals, blanks, hyphens, brackets or a letter more", ["n8", "n9", "n10", "n11"].every((id) => row(id) && !beside(id)), ["n8", "n9", "n10", "n11"].map(beside));
  check("side: a name nothing like it, or only an emoji, has the @handle beside it", beside("n4") === "@helpdesk" && beside("n7") === "@party", [beside("n4"), beside("n7")]);
  check("side: two of the same name both have theirs", beside("n5") === "@twin-one" && beside("n6") === "@twin-two", [beside("n5"), beside("n6")]);
  check("side: a name is one piece, without a blank in it", list.every(([id, , name]) => row(id).querySelector("b").childNodes.length === 1 && row(id).querySelector("b").textContent === name), row("n1").innerHTML);
  check("side: a screen reader hears name, @handle and status of each", list.every(([id, handle, name]) => row(id).querySelector(".sr").textContent.trim() === `${name} @${handle}` && row(id).querySelector(".bot-sub").textContent.includes("還沒連上") && row(id).querySelector(".bot-head").getAttribute("aria-hidden") === "true"), list.map(([id]) => row(id).querySelector(".bot-text").innerHTML));
  check("side: so does the tooltip", list.every(([id, handle, name]) => row(id).title.startsWith(`${name} @${handle} · `)), row("n1").title);
  check("side: a label is on the line below, not beside the name", !row("n3").querySelector(".bot-head .pill") && row("n3").querySelector(".bot-sub .pill.only")?.textContent === "只聽真人", row("n3").innerHTML);
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
