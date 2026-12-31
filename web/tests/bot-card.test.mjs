// Press a bot in the conversation and see what it does in this channel:
// web/app.js with a mocked Supabase client and hub API.
//   cd web/tests && npm install jsdom@25 && node bot-card.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-card-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", ME = "u1", BOSS = "u9";
const agent = (id, handle, x = {}) => ({ id, handle, display_name: handle.toUpperCase(), workspace_id: WS, created_by: BOSS, duty: null, ...x });
const said = (id, who, body, ago, x = {}) => ({ id, channel_id: "ch1", sender_kind: "agent", sender_agent_id: who, type: "text", body, created_at: iso(ago), hop: 1, ...x });
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }],
  agents: [agent("a1", "scout", { duty: "查<b>資料</b>" }), agent("a2", "coder"), agent("a3", "away"), agent("a4", "old", { archived_at: iso(9) })],
  connectors: [{ id: "k1", agent_id: "a1", status: "connected", self_status: "idle", capabilities: [], version: "botdle-py/0.8.0", paired_at: iso(9000), last_poll_at: iso(5), last_heartbeat_at: iso(5), observed_poll_interval_seconds: 10 }], message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], channel_briefs: [],
  channel_members: [{ id: "m1", kind: "agent", agent_id: "a1", channel_id: "ch1", duty: null }, { id: "m2", kind: "agent", agent_id: "a2", channel_id: "ch1", duty: null }],
  workspace_members: [{ workspace_id: WS, user_id: ME, role: "member" }],
  messages: [
    said("n1", null, "", 900, { sender_kind: "system", type: "status", meta: { event: "bot_joined", agent_id: "a2", handle: "coder", display_name: "CODER" } }),
    said("h1", null, "@scout @away @all 早", 800, { sender_kind: "human", sender_user_id: ME }),
    said("b1", "a1", "早，@coder 也在", 700), said("b2", "a1", "再一句", 690), said("b3", "a4", "我已經不在了", 600), said("b4", "a3", "路過", 500),
    said("h2", null, "我是別人", 400, { sender_kind: "human", sender_user_id: BOSS })],
};
const line = (id, x) => ({ agent_id: id, owner: { user_id: BOSS }, connection: { kind: "connector", replies: "at_once" }, last_seen_at: iso(120), human_only: false, open_task_count: 0, open_tasks: [], duty: null, ...x });
const roster = [line("a1", { open_task_count: 1, open_tasks: [{ state: "open", title: "找<i>景點</i>" }] }), line("a2", { owner: { user_id: ME } })];
const rpcs = [], hubCalls = []; let hubError = null, rpcError = null;
function from(t) {
  const eq = [];
  const q = { then: (ok, no) => {
    const rows = structuredClone(T[t]).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v));
    return Promise.resolve({ data: t === "messages" ? rows.reverse() : rows, error: null }).then(ok, no);
  } };
  for (const m of ["select", "order", "limit", "gte", "is", "in"]) q[m] = () => q;
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  return q;
}
let authCb, sub;
globalThis.__mock = { createClient: () => ({
  from, rpc: async (fn, args) => { if (["task_list", "waiting_on_me", "task_quota", "channel_threads"].includes(fn)) return { data: null, error: { code: "PGRST202" } }; if (["e2e_access", "push_state", "my_workspaces", "workspace_seen"].includes(fn)) return { data: false, error: null }; rpcs.push([fn, args]); return rpcError ? { data: null, error: { message: rpcError } } : { data: structuredClone(roster), error: null }; },
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => (sub = { on: () => sub, subscribe: (cb) => { sub.status = cb; return sub; } }),
  removeChannel: () => {},
}) };
globalThis.fetch = async (url, opts) => {
  const p = url.split("/functions/v1/api")[1];
  if (!p) return { ok: false };
  if (p === "/owner/bootstrap") return { ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: BOSS } }) };
  const body = JSON.parse(opts.body);
  hubCalls.push([p, body]);
  if (hubError) return { ok: false, status: 403, json: async () => ({ message: hubError }) };
  const m = /bots\/(\w+)\/duty$/.exec(p), duty = body.duty?.trim() || null;
  if (m) T.channel_members.find((x) => x.agent_id === m[1]).duty = duty;
  return { ok: true, json: async () => ({ duty }) };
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
const card = () => $("bot-sheet") ?? d.createElement("dialog"), first = () => $("bot-page-state"), says = (...x) => x.every((s) => first().textContent.includes(s));
const li = (id) => [...d.querySelectorAll("#messages li")].find((x) => x.dataset.id === id);
const shut = () => { card().open = false; card().dispatchEvent(new w.Event("close")); };
const press = async (n) => { shut(); n?.click(); await wait(); return !!n && card().open; };
const button = (text) => [...card().querySelectorAll("button")].find((b) => b.textContent === text);
const settle = async () => { globalThis.__tick(); sub.status("SUBSCRIBED"); await wait(400); };

authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: ME, email: "me@example.com" } });
await wait(); sub.status("SUBSCRIBED"); await wait();

// --- where a bot can be pressed
check("nothing about the channel is read before a bot is pressed", !rpcs.length);
check("a bot's face opens it", await press(li("b1").querySelector(".avatar button")) && $("bot-title").textContent === "SCOUT" && $("bot-state").textContent.includes("@scout"), card().textContent);
check("so does its name", await press(li("b1").querySelector(".msg-head button")) && $("bot-title").textContent === "SCOUT");
check("and an @ of it in a message, a person's or a bot's", await press(li("h1").querySelector(".at-bot")) && $("bot-state").textContent.includes("@scout") && await press(li("b1").querySelector(".at-bot")) && $("bot-state").textContent.includes("@coder"));
check("which also answers to Enter and Space", ["Enter", " "].every((key) => { shut(); const n = li("b1").querySelector(".at-bot"); const e = new w.Event("keydown", { bubbles: true, cancelable: true }); e.key = key; n.dispatchEvent(e); return n.getAttribute("tabindex") === "0" && n.getAttribute("role") === "button" && card().open && e.defaultPrevented; }));
check("and the line that says it joined", await press(li("n1").querySelector("button")) && $("bot-state").textContent.includes("@coder"));
check("@all, people and a deleted bot can't be pressed", ![...li("h1").querySelectorAll(".at-bot")].find((n) => n.textContent === "@all").hasAttribute("role")
  && !li("h2").querySelector(".avatar button, .msg-head button") && !li("b3").querySelector(".avatar button, .msg-head button"));
check("one stop for the keyboard in each message: the face is left out", li("b1").querySelector(".avatar button").getAttribute("tabindex") === "-1" && !!li("b1").querySelector(".avatar button").getAttribute("aria-label"));

// --- what it says, to a member
await press(li("b1").querySelector(".avatar button"));
check("what it does here, under the channel's name", says("在 #general 負責什麼", "查<b>資料</b>"), card().textContent);
check("as text, never as HTML", card().open && !card().querySelector(".duty b") && !card().querySelector("i:not(.face i)"));
check("the owner's default is told apart from what was written for this channel", says("主人寫的"), card().textContent);
check("then what Botdle knows: owner, how fast, last seen (once), tasks", says("主人：成員", "被 @ 就會處理", "1 件未完成任務", "找<i>景點</i>") && first().textContent.split("最後回應").length === 2, card().textContent);
check("a member gets nothing to write with", !button("改這一句") && !button("寫一句") && $("bot-tab-set").hidden && !$("bot-page-set").children.length);
await press(li("n1").querySelector("button"));
check("one that is not connected is not said to answer when mentioned", says("2 分鐘前") && !says("被 @ 就會處理"), card().textContent);
check("nobody wrote anything: it says so in grey, underlined with dashes, and who can", says("還沒寫負責什麼", "擁有者或管理員") && first().querySelector(".duty-here .unset")?.textContent === "還沒寫負責什麼" && /\.unset \{[^}]*var\(--muted\)[^}]*dashed/.test(fs.readFileSync(dir + "style.css", "utf8")), card().textContent);
await press(li("b4").querySelector(".avatar button"));
check("a bot that left the channel: says so, and offers no @", says("不在 #general") && !button("在訊息裡叫它"), card().textContent);
T.agents[0].audience = "owner"; T.workspace_members.push({ workspace_id: WS, user_id: "u9", role: "owner" }); await settle(); await press(li("b1").querySelector(".avatar button"));
check("one that listens to its owner only: a member reads so on the first page, and not that it answers", says("只聽", "其他人 @ 它不會叫醒它", "主人：") && !says("被 @ 就會處理"), first().textContent);
delete T.agents[0].audience; T.workspace_members.pop(); await settle();
rpcError = "boom";
await press(li("b1").querySelector(".avatar button"));
check("what Botdle knows can't be read: the description still shows, with the reason", says("查<b>資料</b>") && says("讀不到"), card().textContent);
rpcError = null;

// --- an admin writes it on the spot, in the one place there is for it
T.workspace_members[0].role = "admin";
T.channels.push({ id: "ch2", name: "trip", workspace_id: WS, hop_limit: 10 }, { id: "ch3", name: "food", workspace_id: WS, hop_limit: 10 });
T.channel_members.push({ id: "m5", kind: "agent", agent_id: "a2", channel_id: "ch2", duty: "訂房" });
await settle(); await press(li("n1").querySelector("button"));
button("寫一句")?.click();
const page = () => $("bot-page-set"), form = () => page().querySelector("form.duties"), box = () => form()?.querySelector("textarea"), wrote = (...x) => x.every((s) => page().textContent.includes(s));
check("an admin can write it right there, up to the hub's limit", box()?.maxLength === 120 && wrote("在 #general") && !page().hidden && d.activeElement === box(), card().textContent);
check("the box is empty: no example in it that looks like a duty", box().value === "" && ![...card().querySelectorAll("textarea, input")].some((x) => x.getAttribute("placeholder")) && wrote("跟平常一樣"));
const others = () => form().querySelector("details");
check("the channels it is in besides are there too, folded, each with its own", others()?.querySelector("summary").textContent === "其他頻道（1）" && !others().open && others().querySelector("textarea").value === "訂房" && others().textContent.includes("在 #trip"), form().textContent);
const submit = async () => { form()?.dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(400); };
if (box()) { box().value = "寫程式、改網頁"; box().dispatchEvent(new w.Event("input")); }
check("once something is written it is no longer said to be as usual", box().closest("label").querySelector(".unset").hidden);
T.agents[0].display_name = "SCOUT2"; await settle();
check("news from the hub leaves what is being typed alone, and the keyboard in it", box()?.value === "寫程式、改網頁" && d.activeElement === box());
hubError = "workspace owner or admin required";
await submit();
check("a refusal is told and keeps the text", box()?.value === "寫程式、改網頁" && wrote("擁有者和管理員"), card().textContent);
hubError = null;
await submit();
const duties = () => hubCalls.filter(([p]) => p.endsWith("/duty"));
check("it is saved for this channel, in the one place the roster reads", JSON.stringify(duties().at(-1)) === JSON.stringify(["/owner/channels/ch1/bots/a2/duty", { duty: "寫程式、改網頁" }]) && duties().length === 2, JSON.stringify(hubCalls));
check("and shows at once, on the page it was opened from, with a button to change it", !box() && !first().hidden && says("寫程式、改網頁", "替這個頻道寫的") && d.activeElement === button("改這一句"), card().textContent);
button("改這一句")?.click();
check("changing starts from what is there", box()?.value === "寫程式、改網頁");
button("取消")?.click();
check("cancel puts the description back", !box() && says("寫程式、改網頁"));
button("改這一句")?.click(); $("bot-tab-state").click();
box().value = "寫到一半"; button("改這一句")?.click();
check("left half-written for another page, it is still there", box()?.value === "寫到一半" && !page().hidden && d.activeElement === box());
others().querySelector("textarea").value = ""; box().value = "寫程式、改網頁"; await submit();
check("emptying another channel's gives it the usual one again", JSON.stringify(duties().at(-1)) === JSON.stringify(["/owner/channels/ch2/bots/a2/duty", { duty: "" }]), JSON.stringify(duties().at(-1)));
// What was read of its other channels is read again each time it is opened.
Object.assign(T.channel_members.find((x) => x.id === "m2"), { duty: "寫程式、改網頁" }); T.channel_members.find((x) => x.id === "m5").duty = "訂車"; await settle(); shut(); li("n1").querySelector("button").click(); button("改這一句")?.click(); await wait();
check("another channel's duty is the one of now, not of the last time", others()?.querySelector("textarea").value === "訂車", others()?.innerHTML);
{ // typed on while it is being sent, and the next one fails
  const real = globalThis.fetch; let nth = 0;
  globalThis.fetch = async (u, o) => { if (!u.endsWith("/duty")) return real(u, o); if (nth++ === 0) { const r = await real(u, o); box().value = "一加一"; return r; } return { ok: false, status: 409, json: async () => ({ message: "boom" }) }; };
  box().value = "一"; others().querySelector("textarea").value = "二"; await submit(); globalThis.fetch = real; hubCalls.length = 0; await submit();
  Object.assign(T.channel_members.find((x) => x.id === "m2"), { duty: "寫程式、改網頁" }); await settle();
  check("what is typed while it is sent is sent the next time", duties().some(([p, b]) => p.endsWith("/ch1/bots/a2/duty") && b.duty === "一加一"), JSON.stringify(duties()));
}
await press(li("n1").querySelector("button"));
button("改這一句")?.click(); await press(li("b1").querySelector(".avatar button"));
check("a half-written text does not follow to the next bot", !box() && $("bot-title").textContent === "SCOUT2");
button("改這一句")?.click();
check("over the owner's default the box is empty, and the default is there to read", box()?.value === "" && wrote("查<b>資料</b>") && form().querySelectorAll("textarea").length === 1, form()?.textContent);

// --- and on from there
await press(li("b1").querySelector(".avatar button"));
button("在訊息裡叫它")?.click();
check("mention it: the card closes and its @ is in the box", !card().open && $("body").value === "@scout ", $("body").value);
await press(li("b1").querySelector(".avatar button")); const fromChat = first().textContent;
shut(); [...d.querySelectorAll("#bots li.bot")].find((x) => x.textContent.includes("@scout")).click(); await wait();
check("from the list of bots it is the same window, the same first page", card().open && !first().hidden && first().textContent === fromChat && !$("bot-card"), first().textContent);
$("bot-tab-link").click();
check("its connection is one press further", !$("bot-page-link").hidden && $("bot-page-link").textContent.includes("中斷連線"));

// --- it opens at the top (a browser keeps the scroll of a closed one; jsdom only the number)
$("bot-body").scrollTop = 99; await settle();
check("news while it is open does not move it", $("bot-body").scrollTop === 99);
$("bot-tab-set").click();
check("another page begins at its top", $("bot-body").scrollTop === 0);
$("bot-body").scrollTop = 99; await press(li("b1").querySelector(".avatar button"));
check("and so does the window", $("bot-body").scrollTop === 0, $("bot-body").scrollTop);

// --- its face hops when the card opens (jsdom has no layout: this only holds the rules to the numbers in faces.js)
d.head.append(Object.assign(d.createElement("style"), { textContent: fs.readFileSync(dir + "style.css", "utf8") }));
globalThis.matchMedia = () => ({ matches: false });
const { hop, drawFace } = await import(path.join(tmp, "faces.js") + "?hop");
let frames; const jumper = drawFace("scout", 0);
Object.defineProperty(jumper, "offsetWidth", { value: 64 }); jumper.animate = (f) => { frames = f; }; jumper.querySelector(".fa-top").animate = () => {};
hop(jumper);
const [, up, tall] = /translateY\(-([\d.]+)px\) scale\([\d.]+, ([\d.]+)\)/.exec(frames.map((f) => f.transform).join());
const reach = +up + 64 * 1.14 * tall - 64; // the tallest top ends 14 of 100 above the face
const above = frames.map((f) => f.zIndex), sheetBody = $("bot-body");
sheetBody.append(jumper); sheetBody.scrollTop = 30; hop(jumper);
check("scrolled, it stays under the title like the rest", frames.every((f) => f.zIndex === 0)); jumper.remove();
for (const id of ["bot-sheet", "icon-sheet"]) {
  const head = w.getComputedStyle($(id).querySelector(".sheet-head")), body = w.getComputedStyle($(id).querySelector(".sheet-body"));
  const room = parseFloat(body.paddingTop), under = -parseFloat(body.marginTop);
  check(`${id}: a hopping face has room before the scrolling part cuts it off`, room >= reach, `${room} < ${reach}`);
  check(`${id}: that room lies under the title, so nothing moves down`, room - under === 8, `${room} - ${under}`);
  check(`${id}: the title covers what scrolls there, but not the face`, head.position === "relative" && head.zIndex > 0 && !!head.background && above.every((z) => z > head.zIndex), `${head.position} ${head.zIndex}`);
}
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
