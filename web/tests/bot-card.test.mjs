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

const WS = "ws1", ME = "u1", BOSS = "u9"; let owner = BOSS;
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
const tables = {}, rpcs = [], hubCalls = []; let hubError = null, rpcError = null;
function from(t) {
  const eq = []; let job = null;
  const q = { then: (ok, no) => {
    if (job) { const was = T[t].filter((r) => eq.every(([k, v]) => r[k] === v)), error = job(); return Promise.resolve({ data: error ? null : was.filter((r) => !T[t].includes(r)), error }).then(ok, no); } // what went
    const rows = structuredClone(T[t]).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v));
    return Promise.resolve({ data: t === "messages" ? rows.reverse() : rows, error: null }).then(ok, no);
  } };
  for (const m of ["select", "order", "limit", "gte", "is", "in"]) q[m] = () => q;
  q.insert = (x) => { job = () => tables.insert(x); return q; }; q.delete = () => { job = () => tables.delete(eq[0][1]); return q; }; q.eq = (k, v) => { eq.push([k, v]); return q; };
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
  if (p === "/owner/bootstrap") return { ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: owner } }) };
  const body = JSON.parse(opts.body);
  hubCalls.push([p, body]);
  if (hubError) return { ok: false, status: 403, json: async () => ({ message: hubError }) };
  const m = /bots\/(\w+)\/duty$/.exec(p), duty = body.duty?.trim() || null;
  if (m) T.channel_members.find((x) => x.agent_id === m[1] && p.includes(`/${x.channel_id}/`)).duty = duty;
  else if (p.endsWith("/duty")) T.agents.find((x) => p === `/owner/agents/${x.id}/duty`).duty = duty;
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
const row = (id) => first().querySelector(`[data-row="${id}"]`), head = (id) => row(id)?.querySelector(".row-text"), told = (id) => head(id)?.querySelector("b + span")?.textContent;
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
check("what it usually does, then the channels it is in; one without words of its own says it is as usual", told("usual") === "查<b>資料</b>" && head("ch1").querySelector("b").textContent === "# general 目前" && told("ch1") === "沿用平常的" && says("平常負責什麼", "在哪些頻道"), first().innerHTML);
check("as text, never as HTML", card().open && head("usual").querySelectorAll("b").length === 1 && !card().querySelector("i:not(.face i)"));
check("a member is told that there may be channels it can't see", says("只列出你看得到的頻道。"), card().textContent);
check("then what Botdle knows: owner, how fast, last seen (once), tasks", says("主人：成員", "被 @ 就會處理", "1 件未完成任務", "找<i>景點</i>") && first().textContent.split("最後回應").length === 2, card().textContent);
check("a member gets words only: nothing to write with, to press or to unfold", !first().querySelector("details, textarea, .remove-bot, .add-seat") && !row("add") && $("bot-tab-set").hidden && !$("bot-page-set").children.length, first().innerHTML);
await press(li("n1").querySelector("button"));
check("one that is not connected is not said to answer when mentioned", says("2 分鐘前") && !says("被 @ 就會處理"), card().textContent);
check("nobody wrote anything: it says so in grey, underlined with dashes", told("usual") === "還沒寫負責什麼" && [head("usual"), head("ch1")].every((x) => x.querySelector(".unset")) && /\.unset \{[^}]*var\(--muted\)[^}]*dashed/.test(fs.readFileSync(dir + "style.css", "utf8")), card().textContent);
await press(li("b4").querySelector(".avatar button"));
check("a bot that is in no channel: says so, and offers no @", says("還沒加入任何頻道") && !says("目前") && !button("在訊息裡叫它"), card().textContent);
T.agents[0].audience = "owner"; T.workspace_members.push({ workspace_id: WS, user_id: "u9", role: "owner" }); await settle(); await press(li("b1").querySelector(".avatar button"));
check("one that listens to its owner only: a member reads so on the first page, and not that it answers", says("只聽", "其他人 @ 它不會叫醒它", "主人：") && !says("被 @ 就會處理"), first().textContent);
delete T.agents[0].audience; T.workspace_members.pop(); await settle();
rpcError = "boom";
await press(li("b1").querySelector(".avatar button"));
check("what Botdle knows can't be read: the description still shows, with the reason", says("查<b>資料</b>") && says("讀不到"), card().textContent);
rpcError = null;

// --- which channels it is in can't be read
{
  const real = T.channel_members; let boom = true;
  Object.defineProperty(T, "channel_members", { configurable: true, get: () => { if (boom) throw new Error("seat boom"); return real; }, set: () => {} });
  await press(li("b1").querySelector(".avatar button"));
  check("why it can't be read is said, and not that it is in none", says("讀不到它在哪些頻道：") && !says("還沒加入任何頻道") && told("usual") === "查<b>資料</b>", first().textContent);
  boom = false; Object.defineProperty(T, "channel_members", { configurable: true, writable: true, value: real });
}

// --- an admin writes it on the spot, in the row of the channel
T.workspace_members[0].role = "admin";
const more = (id, name, x = {}) => ({ id, name, workspace_id: WS, hop_limit: 10, ...x });
T.channels.push(more("ch2", "trip"), more("ch3", "food"), more("ch4", "asleep", { paused_at: iso(9000) }), more("ch5", "nap", { paused_at: iso(9000) }), more("ch6", "gone", { archived_at: iso(9) }));
T.channel_members.push({ id: "m5", kind: "agent", agent_id: "a2", channel_id: "ch2", duty: "訂房" }, { id: "m6", kind: "agent", agent_id: "a2", channel_id: "ch4", duty: null });
await settle(); await press(li("n1").querySelector("button"));
const box = (id) => row(id)?.querySelector("textarea"), submit = async (id) => { row(id)?.querySelector("form")?.dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(400); };
const duties = () => hubCalls.filter(([p]) => p.endsWith("/duty"));
check("the open channel is first and says so, and a paused one says that it is", [...row("ch1").parentElement.children].map((x) => x.dataset.row).join() === "ch1,ch2,ch4,add" && head("ch1").textContent.includes("目前") && !head("ch2").textContent.includes("目前") && head("ch4").textContent.includes("已暫停"), first().textContent);
check("the usual one is its owner's to write: an admin reads it", !box("usual") && !!head("usual"));
check("an admin writes the one of a channel right there, up to the hub's limit", box("ch1")?.maxLength === 120 && !row("ch1").open && box("ch1").getAttribute("aria-label") === "在 #general 負責什麼" && d.getElementById(box("ch1").getAttribute("aria-describedby"))?.textContent.includes("留空就沿用平常的。"), row("ch1").innerHTML);
check("the box is empty: no example in it that looks like a duty", box("ch1").value === "" && ![...card().querySelectorAll("textarea, input")].some((x) => x.getAttribute("placeholder")));
check("each channel has its own", told("ch2") === "訂房" && box("ch2").value === "訂房");
row("ch1").open = true; row("ch2").open = true; box("ch1").focus(); box("ch1").value = "寫程式、改網頁"; box("ch2").value = "訂到一半";
T.agents[0].display_name = "SCOUT2"; T.channels.find((c) => c.id === "ch2").paused_at = iso(5); await settle();
check("news from the hub leaves what is being typed alone, and the keyboard in it", box("ch1")?.value === "寫程式、改網頁" && d.activeElement === box("ch1") && row("ch1").open);
check("and what was left half-written in another row, while its line tells the news", box("ch2")?.value === "訂到一半" && row("ch2").open && head("ch2").textContent.includes("已暫停"), row("ch2")?.innerHTML);
$("bot-tab-rights").click(); $("bot-tab-state").click();
check("left for another page, it is still there", box("ch1").value === "寫程式、改網頁" && box("ch2").value === "訂到一半");
hubError = "workspace owner or admin required";
await submit("ch1");
check("a refusal is told in its row and keeps the text", box("ch1")?.value === "寫程式、改網頁" && row("ch1").open && row("ch1").querySelector("[role=alert]").textContent.includes("擁有者和管理員"), row("ch1").textContent);
hubError = null; box("ch1").focus(); hubCalls.length = 0;
await submit("ch1");
check("it is saved for this channel", JSON.stringify(duties()) === JSON.stringify([["/owner/channels/ch1/bots/a2/duty", { duty: "寫程式、改網頁" }]]), JSON.stringify(hubCalls));
check("and shows at once in its row, which closes with the keyboard on it", told("ch1") === "寫程式、改網頁" && !row("ch1").open && d.activeElement === row("ch1").querySelector("summary"), row("ch1").innerHTML);
check("what is half-written in the other row is not sent with it, and stays", box("ch2").value === "訂到一半" && told("ch2") === "訂房");
row("ch1").open = true; hubCalls.length = 0; await submit("ch1");
check("saved as it was: the row closes, and nothing is sent", !row("ch1").open && !duties().length);
box("ch2").value = ""; await submit("ch2");
check("emptying it gives the channel the usual one again", JSON.stringify(duties().at(-1)) === JSON.stringify(["/owner/channels/ch2/bots/a2/duty", { duty: "" }]) && told("ch2") === "沿用平常的", JSON.stringify(duties().at(-1)));
{ // typed on while it is being sent
  const real = globalThis.fetch; row("ch1").open = true; box("ch1").value = "一";
  globalThis.fetch = async (u, o) => { const res = await real(u, o); if (u.endsWith("/duty")) box("ch1").value = "一加一"; return res; };
  await submit("ch1"); globalThis.fetch = real;
  check("what is typed while it is sent stays, in the open row", box("ch1").value === "一加一" && row("ch1").open && told("ch1") === "一", row("ch1").innerHTML);
  hubCalls.length = 0; await submit("ch1");
  check("and is sent the next time", duties().at(-1)?.[1].duty === "一加一" && !row("ch1").open, JSON.stringify(duties()));
}
// What was read of its other channels is read again each time it is opened, and with news.
T.channel_members.find((x) => x.id === "m5").duty = "訂車"; await press(li("n1").querySelector("button"));
check("another channel's duty is the one of now, not of the last time", told("ch2") === "訂車", first().textContent);
row("ch1").open = true; box("ch1").value = "寫到一半"; await press(li("b1").querySelector(".avatar button"));
check("a half-written text does not follow to the next bot", $("bot-title").textContent === "SCOUT2" && box("ch1")?.value === "", first().innerHTML);
// its owner
T.agents.find((x) => x.id === "a2").created_by = ME; await settle(); await press(li("n1").querySelector("button"));
row("usual").open = true; box("usual").value = "寫程式"; hubCalls.length = 0; await submit("usual");
check("its owner writes the usual one, which counts wherever there is no other", JSON.stringify(duties()) === JSON.stringify([["/owner/agents/a2/duty", { duty: "寫程式" }]]) && told("usual") === "寫程式" && !row("usual").open && told("ch4") === "沿用平常的", first().textContent);
T.agents.find((x) => x.id === "a2").created_by = BOSS; await settle();

// --- in and out of a channel
const seats = [], gone = []; let refuse = null;
tables.insert = (x) => { seats.push(x); if (refuse) return { message: refuse }; T.channel_members.push({ ...x, id: `new-${x.channel_id}`, duty: null }); return null; };
tables.delete = (id) => { gone.push(id); if (refuse) return { message: refuse }; T.channel_members = T.channel_members.filter((x) => x.id !== id); return null; };
await press(li("n1").querySelector("button"));
const add = (id) => row("add")?.querySelector(`[data-row="${id}"]`), answer = async (id) => { await wait(50); $(id).click(); await wait(500); };
check("where it can be added: neither where it is, nor an archived one", [...row("add").querySelectorAll(".member")].map((x) => x.dataset.row).join() === "ch3,ch5", row("add").textContent);
check("a paused one can't be joined, and says why", add("ch5").querySelector("button").disabled && add("ch5").textContent.includes("恢復後才能加入") && d.getElementById(add("ch5").querySelector("button").getAttribute("aria-describedby")).textContent === "恢復後才能加入");
check("each button names the bot and the channel", add("ch3").querySelector("button").getAttribute("aria-label") === "把 @coder 加入 #food");
refuse = "no way"; row("add").open = true; add("ch3").querySelector("button").click(); await wait(500);
check("a refusal is told, and it is not listed as in", $("toast").textContent.includes("加入失敗") && !!add("ch3") && !row("ch3")?.matches("details"), $("toast").textContent);
refuse = null; add("ch3").querySelector("button").focus(); add("ch3").querySelector("button").click(); await wait(500);
check("added, the channel is in the list, with the keyboard on it", seats.at(-1)?.agent_id === "a2" && seats.at(-1).channel_id === "ch3" && row("ch3")?.matches("details") && $("toast").textContent === "已把 @coder 加入 #food" && row("ch3").contains(d.activeElement), first().textContent);
row("ch3").open = true; row("ch3").querySelector(".remove-bot").click(); await wait(50);
check("before it is taken out, it is asked, with the channel's name and what it means", $("ask").textContent.includes("把 @coder 移出 #food？") && $("ask").textContent.includes("bot 本身不會被刪掉"), $("ask").textContent);
await answer("ask-no");
check("no: nothing happens", !gone.length && !!row("ch3"));
row("ch3").querySelector(".remove-bot").click(); await answer("ask-yes");
check("yes: that seat goes, and the channel can be joined again", gone.join() === "new-ch3" && !!add("ch3") && [...row("ch1").parentElement.children].every((x) => x.dataset.row !== "ch3"), JSON.stringify(gone));
{ // The hub leaves out what one may not take away, without an error.
  const real = tables.delete; tables.delete = () => null; $("toast").textContent = "";
  row("ch4").querySelector(".remove-bot").click(); await answer("ask-yes");
  check("nothing was taken away: it says so and why, and the bot is still listed there", $("toast").textContent === "移出失敗：它可能已經不在這個頻道，或你不能移出它" && !!row("ch4")?.matches("details"), $("toast").textContent);
  T.channel_members = T.channel_members.filter((x) => x.id !== "m6"); row("ch4").querySelector(".remove-bot").click(); await answer("ask-yes");
  check("... and it goes from the list when it was gone already", !row("ch4")?.matches("details") && $("toast").textContent.includes("移出失敗"), first().textContent);
  T.channel_members.push({ id: "m6", kind: "agent", agent_id: "a2", channel_id: "ch4", duty: null }); tables.delete = real; await settle(); await press(li("n1").querySelector("button"));
}
row("ch4").open = true;
check("it can be taken out of a paused channel", !!row("ch4").querySelector(".remove-bot:not(:disabled)"));
{ // It is read again and that fails: what was known stays, and what is being typed.
  const real = T.channel_members; let boom = true;
  row("ch1").open = true; box("ch1").focus(); box("ch1").value = "寫到一半";
  Object.defineProperty(T, "channel_members", { configurable: true, get: () => { if (boom && new Error().stack.includes("loadSeats")) throw new Error("seat boom"); return real; }, set: () => {} });
  T.agents[0].display_name = "SCOUT3"; await settle();
  check("it can't be read again: that is told, the list stays, and so do the words half written", says("讀不到它在哪些頻道：") && !!row("ch4") && !says("還沒加入任何頻道") && box("ch1").value === "寫到一半" && d.activeElement === box("ch1"), first().textContent);
  boom = false; Object.defineProperty(T, "channel_members", { configurable: true, writable: true, value: real }); shut();
}
// Who is in a 🔒 channel is signed with its key, in its settings.
T.channels.push(more("ch7", "vault", { e2e: true })); await settle();
{ const real = T.connectors, runs = { ...real[0], id: "k7", agent_id: "a2" }, SET = "要到這個頻道的設定加入或移出。";
  const told7 = async (...connectors) => { T.connectors = [...real, ...connectors]; await settle(); await press(li("n1").querySelector("button")); return add("ch7").querySelector("button") ? "a button" : add("ch7").querySelector(".row-sub, span[id^=seat-no]").textContent; };
  const is = async (name, want, ...connectors) => { const got = await told7(...connectors); check(`a 🔒 channel in the list, ${name}: no button, and what to do or why not`, got === want, got); };
  await is("a bot that can join", SET, { ...runs, version: "botdle-py/0.19.0" });
  await is("one with an older connector", "連線程式要先更新，才能加入", { ...runs, version: "botdle-py/0.18.1" });
  await is("one connected with an address", "這種 bot 會讓 Botdle 讀到內容，不能加入 🔒 頻道。用連線程式連的 bot 才可以", { ...runs, version: null, capabilities: ["mcp"] });
  await is("one that was never connected", "先把它連上，才能加入");
  await is("one whose connection was ended", "先把它連上，才能加入", { ...runs, version: "botdle-py/0.19.0", status: "revoked" });
  T.channels.at(-1).paused_at = iso(9);
  await is("paused, a bot that can join", "恢復後才能加入", { ...runs, version: "botdle-py/0.19.0" });
  await is("paused, one that never can", "這種 bot 會讓 Botdle 讀到內容，不能加入 🔒 頻道。用連線程式連的 bot 才可以", { ...runs, version: null, capabilities: ["mcp"] });
  delete T.channels.at(-1).paused_at; T.connectors = real; await settle(); }
T.channel_members.push({ id: "m7", kind: "agent", agent_id: "a3", channel_id: "ch7", duty: null }); await press(li("b4").querySelector(".avatar button"));
check("a bot in one: it says where it is taken out, without a button", row("ch7")?.matches("details") && !row("ch7").querySelector(".remove-bot") && row("ch7").querySelector(".fold-body").textContent.includes("這個頻道的設定"), first().textContent);
check("... and ordinary channels are offered to it as well", [...row("add")?.querySelectorAll(".add-seat") ?? []].length > 0, first().textContent);
T.channels.pop(); T.channel_members = T.channel_members.filter((x) => x.id !== "m7");
// Someone who manages one channel, and is a plain member otherwise.
T.workspace_members[0].role = "member"; T.channel_members.push(...["ch1", "ch3"].map((channel_id) => ({ id: `me-${channel_id}`, kind: "human", user_id: ME, agent_id: null, channel_id, permission: "admin" })));
await settle(); await press(li("n1").querySelector("button"));
check("who manages a channel can take it out there, but not write what it does", !!row("ch1").querySelector(".remove-bot") && !first().querySelector("textarea"), row("ch1").innerHTML);
check("in the others there is nothing to press, and only theirs is offered", !row("ch2").matches("details") && [...row("add").querySelectorAll(".member")].map((x) => x.dataset.row).join() === "ch3", first().textContent);
T.channel_members = T.channel_members.filter((x) => x.kind === "agent"); T.workspace_members[0].role = "admin"; await settle();

// --- an archived channel that is open: what a bot did there is read, and nothing is changed
{ const here = T.channels[0], seat = T.channel_members.find((x) => x.id === "m1"); here.archived_at = iso(9); seat.duty = "看新聞"; await settle(); await press(li("b1").querySelector(".avatar button"));
  check("the bot's duty in the archived channel is there, which says that it is archived", told("ch1") === "看新聞" && head("ch1").textContent.includes("已封存") && !says("還沒加入任何頻道"), first().textContent);
  check("... to read only", !row("ch1").matches("details") && !row("ch1").querySelector("button, textarea, summary"), row("ch1").outerHTML);
  await press(li("n1").querySelector("button"));
  check("another bot there: the open one first, then those it can still be changed in", [...row("ch1").parentElement.children].map((x) => x.dataset.row).join().startsWith("ch1,ch2,ch4") && !!box("ch2") && !box("ch1"), first().textContent);
  here.archived_at = null; seat.duty = null; await settle(); }

// --- who added it has left: it is the workspace owner's, as the hub has it
{ const again = async () => { authCb("SIGNED_OUT", null); await wait(); authCb("SIGNED_IN", { access_token: "jwt", user: { id: ME, email: "me@example.com" } }); await wait(600); };
  const a = T.agents.find((x) => x.id === "a2"); a.created_by = "u-left"; await settle(); await press(li("n1").querySelector("button"));
  check("who added it has left: an admin still only reads the usual one", !box("usual") && !!head("usual"));
  shut(); owner = ME; T.workspace_members[0].role = "owner"; await again(); await press(li("n1").querySelector("button"));
  check("... and the workspace's owner writes it", !!box("usual"), first().textContent);
  a.created_by = BOSS; T.workspace_members.push({ workspace_id: WS, user_id: BOSS, role: "member" }); await settle(); await press(li("n1").querySelector("button"));
  check("... not while who added it is here", !box("usual") && !!head("usual"), first().textContent);
  shut(); T.workspace_members.pop(); owner = BOSS; T.workspace_members[0].role = "admin"; await again(); }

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
