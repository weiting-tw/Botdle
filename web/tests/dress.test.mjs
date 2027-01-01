// Give a bot another face (dressBot) and see it on the page: web/app.js with a
// mocked Supabase client and hub API.
//   cd web/tests && npm install jsdom@25 && node dress.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-dress-"));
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
  agents: [agent("a1", "scout", { created_at: "2026-12-25T00:00:00+00:00" }), agent("a2", "coder", { created_by: ME, created_at: "2026-12-20T00:00:00+00:00" })],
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
  const body = JSON.parse(opts.body);
  if (p !== "/owner/plan" && p !== "/owner/invites/mine") hubCalls.push([p, body]); // the page asks for these by itself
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
const li = (id) => [...d.querySelectorAll("#messages li")].find((x) => x.dataset.id === id);
const who = (id) => li(id)?.querySelector(".msg-head .who")?.textContent, letter = (id) => li(id)?.querySelector(".avatar .person")?.textContent;
const settle = async () => { globalThis.__tick(); sub.status("SUBSCRIBED"); await wait(400); };
const submit = async (f) => { f.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })); await wait(400); };
const sheet = $("bot-body"), form = () => sheet.querySelector("form.dress"), pen = () => sheet.querySelector("button.dress-open");
const openBot = (handle) => { $("bot-sheet").open = false; [...d.querySelectorAll("#bots li.bot")].find((x) => x.textContent.includes(`@${handle}`)).click(); };

const F = await import(path.join(tmp, "faces.js"));
const art = (n) => n?.querySelector(".face svg")?.innerHTML, drawn = (l) => F.drawFace("x", 0, { look: l }).querySelector("svg").innerHTML;
const stage = () => art(sheet.querySelector(".dress-stage")), inList = (handle) => art([...d.querySelectorAll("#bots li.bot")].find((x) => x.textContent.includes(`@${handle}`)));
const press = (words) => [...form().querySelectorAll("button")].find((b) => b.textContent === words).click(), can = (words) => ![...form().querySelectorAll("button")].find((b) => b.textContent === words).disabled;
const options = () => [...sheet.querySelectorAll(".dress-options button")], chosen = () => options().filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.dataset.x).join();
const ORIGINAL = drawn(F.looks("coder", "2026-12-20"));

authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: ME, email: "me@example.com" } });
await wait(); sub.status("SUBSCRIBED"); await wait();
check("a bot from before has its old face", inList("coder") === ORIGINAL && inList("scout") === drawn(F.looks("scout")));
openBot("scout");
check("a member can't change the face of someone else's bot", $("bot-sheet").open && !pen());
openBot("coder"); pen().click();
check("the owner of the bot can: it shows the face it has, nothing to save yet", stage() === ORIGINAL && !can("儲存") && !can("換回原本的臉"), stage());
check("six kinds of parts, the heads first", sheet.querySelectorAll(".dress-tabs button").length === 6 && options().length === 8 && !chosen());
check("every option has a name for a screen reader", options().every((b, i) => b.getAttribute("aria-label") === `頭形 ${i + 1}`), options()[0]?.getAttribute("aria-label"));
options()[3].click();
check("pressing one puts it on, and marks it", chosen() === "3" && stage() === art(options()[3]) && stage() !== ORIGINAL && can("儲存") && can("換回原本的臉"));
press("面板");
check("another kind of part", options().length === 4 && sheet.querySelector(".dress-tabs [aria-pressed=true]").textContent === "面板");
options().find((b) => b.dataset.x === "mask").click();
press("頭形");
check("parts that don't go together: the one chosen last stays, the other makes room", chosen() === "0", chosen());
press("眼睛"); options()[9].click(); await settle();
check("a refresh leaves it alone", !!form() && chosen() === "9");
press("換回原本的臉");
check("back to the face it had, nothing to save", stage() === ORIGINAL && !chosen() && !can("儲存"));
const die = () => form().querySelector(".dress-any .die"), pips = () => die().querySelectorAll("circle").length, before = pips();
press("擲骰子");
check("the dice rolls: nothing to save until it stops", form().querySelector(".dress-any.rolling") && !can("儲存") && pips() !== before && die().getAttribute("aria-hidden") === "true");
await wait(800); const random = stage();
check("then a random face stays", !form().querySelector(".rolling") && random !== ORIGINAL && can("儲存") && options().length === 16 && chosen() !== "");
press("擲骰子"); await wait(200); options()[2].click(); const picked = stage(); await wait(700);
check("choosing a part while it rolls ends it, and that part stays", chosen() === "2" && stage() === picked && can("儲存"), chosen());
press("擲骰子"); await wait(100); press("嘴巴"); check("nor can it be saved after looking at other parts", !can("儲存")); await wait(800);
check("it goes on and stops", can("儲存") && options().length !== 16);
w.matchMedia = () => ({ matches: true, addEventListener() {} }); globalThis.matchMedia = w.matchMedia; const last = stage(); press("擲骰子");
check("with less motion: a new face at once", stage() !== last && can("儲存") && !form().querySelector(".rolling")); delete w.matchMedia; delete globalThis.matchMedia;
press("擲骰子"); await wait(100);
press("取消");
await wait(700);
check("cancel changes nothing, a rolling dice included", !form() && !hubCalls.length && inList("coder") === ORIGINAL);
pen().click(); press("耳朵"); options().find((b) => b.dataset.x === "point").click(); const mine = stage();
hubError = "workspace owner or admin required"; await submit(form());
check("a refusal is told, what was chosen stays", form()?.querySelector(".error").textContent.includes("擁有者和管理員") && stage() === mine && can("儲存"), form()?.textContent);
hubError = null; await submit(form());
const [to, sent] = hubCalls.at(-1);
check("saved as its parts", to === "/owner/agents/a2/face" && F.readFace(sent.face)?.ears === "point", JSON.stringify(sent));
check("the list, the chat and the bot's page show it", !form() && inList("coder") === mine && art(li("b1")) === mine && art($("bot-sheet").querySelector(".bot-hero")) === mine);
pen().click();
check("next time it begins with that one", stage() === mine && !can("儲存") && can("換回原本的臉"));
press("換回原本的臉"); await submit(form());
check("its original face again: nothing is kept", hubCalls.at(-1)[1].face === null && inList("coder") === ORIGINAL && $("toast").textContent.includes("原本的臉"));
T.agents[0].face = "3 one none 5 smile visor"; await settle();
check("what someone else chose comes without a reload", inList("scout") === drawn(F.readFace("3 one none 5 smile visor")));
T.agents[0].face = "3 hat none 5 smile visor"; await settle();
check("a part this page doesn't know: its own face", inList("scout") === drawn(F.looks("scout")));
T.workspace_members[0].role = "admin"; await settle(); openBot("scout");
check("an admin can change any bot's", !!pen());

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
