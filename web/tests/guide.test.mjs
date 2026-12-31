// The first steps for someone new: say hello to the built-in bot, connect their
// own, get its first answer. web/app.js with a mocked Supabase client and hub.
//   cd web/tests && npm install jsdom@25 && node guide.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const results = [];
const check = (n, ok, info = "") => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : `  ${info}`)); };
const wait = (ms = 230) => new Promise((r) => setTimeout(r, ms));
const WS = "ws1", ME = "u1", iso = (s = 0) => new Date(Date.now() - s * 1000).toISOString();
const store = { local: new Map(), session: new Map() };
const storage = (m) => ({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) });
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "((f) => { globalThis.__tick = f; })(");
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");

const agent = (id, handle, x = {}) => ({ id, handle, display_name: handle[0].toUpperCase() + handle.slice(1), workspace_id: WS, created_by: ME, ...x });
const conn = (id, agent_id, x = {}) => ({ id, agent_id, workspace_id: WS, status: "connected", self_status: "idle", capabilities: [], version: "botdle-py/0.10.0", paired_at: iso(5), last_poll_at: iso(), last_heartbeat_at: iso(), observed_poll_interval_seconds: 10, ...x });
const member = (agent_id, channel_id = "ch1") => ({ id: `m-${agent_id}-${channel_id}`, kind: "agent", agent_id, channel_id });
let n = 0;
const msg = (who, body, x = {}) => ({ id: `msg${++n}`, channel_id: "ch1", type: "text", body, hop: 0, attachments: [], mentioned_agent_ids: [], sender_user_id: null, reply_to_id: null, created_at: iso(-n),
  ...(who === ME ? { sender_kind: "human", sender_user_id: ME } : { sender_kind: "agent", sender_agent_id: who }), ...x });
// What a new person has: #general with the built-in bot in it.
const fresh = () => ({ channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "dev", workspace_id: WS, hop_limit: 10 }],
  agents: [agent("a1", "echo")], connectors: [conn("k1", "a1", { capabilities: ["echo", "hosted"], version: "hosted-echo/1" })], channel_members: [member("a1")],
  messages: [msg("x", "", { sender_kind: "system", type: "status", meta: { event: "bot_joined", agent_id: "a1", handle: "echo", display_name: "Echo" } })],
  message_state_log: [], delivery_events: [], approvals: [], task_assignments: [] });
let T, d, w, authCb, expires = 1800;
// What the server has: `account` is each person's user_metadata, the same for every device.
// asked: the requests for it and for who has spoken. broken, held: these fail, or wait.
let account, asked, broken, held;
const request = async (what, answer) => { asked.push(what); await held[what]; if (broken[what]) throw new Error("offline"); return answer(); };
const count = (what) => asked.filter((x) => x === what).length;
const hold = (what) => { let go; held[what] = new Promise((r) => { go = r; }); return async () => { delete held[what]; go(); await wait(); }; };

let sealed = null;
// The page, loaded (again) by `user` with what the browser kept. `stale`: the session
// this device kept, from before the account was changed on another one.
async function load(user = ME, stale) {
  asked = [];
  const session = (meta) => ({ access_token: "jwt", user: { id: user, email: "me@example.com", user_metadata: structuredClone(meta) } });
  // Like supabase-js (getUser with a token only asks whether the sign-in is still there): what goes wrong is in `error`, and an update is told to the page before it returns.
  const auth = { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {},
    getUser: (token) => token ? Promise.resolve({ data: { user: session({}).user }, error: null }) : request("getUser", () => ({ data: { user: session(account[user] ?? {}).user }, error: null })).catch((error) => ({ data: { user: null }, error })),
    updateUser: ({ data }) => request("updateUser", () => { account[user] = { ...account[user], ...data }; authCb("USER_UPDATED", session(account[user])); return { data: {}, error: null }; }).catch((error) => ({ data: { user: null }, error })) };
  w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window; d = w.document;
  for (const k of ["document", "location", "history", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
  globalThis.window = w; globalThis.localStorage = storage(store.local); globalThis.sessionStorage = storage(store.session);
  const from = (t) => {
    const eq = [], among = []; let made = null, max = Infinity;
    const q = { then: (ok, no) => { const rows = made ?? structuredClone(T[t] ?? []).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v) && among.every(([k, v]) => v.includes(r[k])));
      const answer = () => ({ data: (["messages", "message_state_log"].includes(t) ? rows.reverse() : rows).slice(0, max), error: null });
      return (t === "messages" && (among.some(([k]) => k === "sender_agent_id") || eq.some(([k]) => k === "sender_user_id")) ? request("spoke", answer).catch((error) => ({ data: null, error })) : Promise.resolve(answer())).then(ok, no); } };
    for (const m of ["select", "order", "gte", "is", "gt", "lte"]) q[m] = () => q;
    q.eq = (k, v) => { eq.push([k, v]); return q; };
    q.in = (k, v) => { among.push([k, v]); return q; };
    q.limit = (n) => { max = n; return q; };
    q.insert = (r) => { made = [msg(ME, r.body, r)]; T[t].push(made[0]); return q; };
    return q;
  };
  globalThis.__mock = { createClient: () => ({ from, removeChannel() {}, auth, ...(sealed ? { rpc: async (fn) => fn === "task_list" ? { data: null, error: { code: "PGRST202" } } : ({ data: fn === "e2e_access" ? { open: true, keys: true, plan: "Pro" } : [], error: null }) } : {}),
    channel: () => ({ on() { return this; }, subscribe() { return this; } }) }) };
  globalThis.fetch = async (url, o) => {
    await held.hub;
    const b = JSON.parse(o?.body || "{}");
    if (!String(url).endsWith("/owner/connect")) return { ok: true, json: async () => ({ workspace: T.workspaces?.[0] ?? { id: WS, name: "W", owner_id: ME } }), text: async () => "" };
    if (!T.agents.some((a) => a.handle === b.handle)) { T.agents.push(agent("a2", b.handle, { display_name: b.display_name })); T.channel_members.push(member("a2")); }
    return { ok: true, json: async () => ({ connect_code: "bdd_code", agent: { handle: b.handle, display_name: b.display_name }, expires_at: iso(-expires) }) };
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-guide-"));
  fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
  for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
  fs.writeFileSync(path.join(tmp, "app.mjs"), src);
  // The keys for 🔒 channels, in the state `sealed`.
  if (sealed) fs.writeFileSync(path.join(tmp, "secret.js"), `const has = { rooms: { has: () => false, open: async () => {}, look: async () => {}, roster: () => [], send: async (c, x) => x }, status: () => ({ state: "${sealed}" }), panel: () => [], why: () => null, open: async (x) => x, banner: () => null };
    export const openSecret = async () => new Proxy(has, { get: (o, k) => k === "then" ? undefined : k in o ? o[k] : async () => {} });`);
  await import(path.join(tmp, "app.mjs"));
  authCb("INITIAL_SESSION", session(stale ?? account[user] ?? {}));
  await wait();
}
// The same person on another device: nothing is kept there yet.
const device = (stale) => { store.local.clear(); store.session.clear(); store.local.set("botdle.lang", "zh-Hant"); return load(ME, stale); };
const $ = (id) => d.getElementById(id);
const again = async () => { d.dispatchEvent(new w.Event("visibilitychange")); await wait(400); };
const shown = () => !$("guide").hidden, text = () => ($("guide").hidden ? "" : $("guide").textContent);
const press = async (label) => { const b = [...$("guide").querySelectorAll("button")].find((x) => x.textContent === label || x.getAttribute("aria-label") === label); if (!b) throw new Error(`no button ${label} in: ${text()}`); b.click(); await wait(60); };
const send = async () => { $("composer").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(300); };
const page = () => $("channel").classList.contains("welcome");
const reset = () => { store.local.clear(); store.session.clear(); store.local.set("botdle.lang", "zh-Hant"); T = fresh(); account = {}; broken = {}; held = {}; };
const orca = (x = {}, ch) => { T.agents.push(agent("a2", "orca")); T.connectors.push(conn("k2", "a2", x)); T.channel_members.push(member("a2", ch)); };
const mark = () => account[ME]?.guide, pending = () => store.local.get("botdle.guide.u1");

// --- the whole way
reset(); await load();
check("someone new sees three steps in the empty conversation", shown() && page() && $("guide").querySelectorAll("li").length === 3 && text().includes("歡迎來到 Botdle"), text());
check("the first is to say hello to the built-in bot", $("guide").querySelector("li.now b").textContent === "跟內建的 bot 說句話");
await press("跟 @echo 打招呼");
check("its button writes the words and leaves sending to the person", $("body").value.startsWith("@echo") && T.messages.length === 1);
check("and says how to send them", text().includes("按右下角的 ↑ 送出"), text());
$("composer").dispatchEvent(new w.Event("submit", { cancelable: true }));
check("at once, before the message is back, it says so", text().includes("等 @echo 回你"), text());
await wait(300);
check("once sent it waits for the answer, above the messages", text().includes("等 @echo 回你") && !page() && $("guide").querySelector(".wait"), text());
T.messages.push(msg("a1", "echo: hi")); await again();
check("the answer leads to the second step", text().startsWith("2/3接上你自己的 bot"), text());
check("which says beforehand that the bot explains itself and asks first", text().includes("會先說明要做什麼，你同意後"), text());
const before = $("guide").querySelector("button.primary"); await again();
check("reading again leaves its buttons alone", $("guide").querySelector("button.primary") === before);
await press("接上我的 bot");
check("its button opens 新增 bot", $("add-sheet").open);
$("pick-code").click(); $("connect-name").value = "Orca"; $("connect-name").dispatchEvent(new w.Event("input"));
$("connect-form").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(300);
check("with a code made, it waits for that bot", text().includes("等 @orca 連上"), text());
check("and the code is kept in this tab", store.session.get("botdle.connect")?.includes("bdd_code"));

// --- the phone loads the page again while they are in another app
await load();
check("loaded again, it still waits for that bot", text().includes("等 @orca 連上"), text());
await press("再看一次那段話");
check("and the same code is there to paste", $("add-sheet").open && !$("connect-result").hidden && $("connect-prompt").textContent.includes("bdd_code") && $("connect-form").hidden, $("connect-prompt").textContent);
$("connect-done").click();
T.connectors.push(conn("k2", "a2", { last_poll_at: null, last_heartbeat_at: null })); await again();
check("a bot that has its credential but isn't running: says so, with the way to the command", text().includes("接上了，但還沒啟動") && text().includes("看怎麼啟動"), text());
check("the used code is not kept", !store.session.has("botdle.connect"));
await press("看怎麼啟動");
check("that is on the bot's page", $("bot-sheet").open && $("bot-body").textContent.includes("botdle run --profile orca"));
Object.assign(T.connectors[1], { last_poll_at: iso(), last_heartbeat_at: iso() }); await again();
check("once it runs: the third step", text().startsWith("3/3叫它做第一件事"), text());
await load();
check("which goes on when the page is loaded again", text().startsWith("3/3"), text());
await press("請 @orca 介紹自己"); await send();
check("asked, it waits for the answer", text().includes("等 @orca 回你"), text());
T.connectors[1].last_poll_at = T.connectors[1].last_heartbeat_at = iso(4000); await again();
check("a bot that stopped meanwhile: says so instead of waiting", text().includes("現在沒辦法回你"), text());
T.connectors[1].last_poll_at = T.connectors[1].last_heartbeat_at = iso();
T.messages.push(msg("a2", "I am Orca")); d.dispatchEvent(new w.Event("visibilitychange")); // it reads, and
Object.defineProperty(d, "hidden", { value: true, configurable: true }); await wait(400); // they are in another app when it is read
check("its answer comes while nobody looks: that is kept until they are back", shown() && $("toast").hidden && !mark(), text());
delete d.hidden; await again();
check("its answer is the end: the strip goes away by itself, and a note says so", !shown() && !$("toast").hidden && $("toast").textContent.includes("@orca 回你了，完成！接下來"), text() || $("toast").textContent);
check("the account has it, and nothing is left on this device", mark() === "off" && !pending());
$("toast").hidden = true; T.messages.push(msg("a2", "One more thing")); await again();
$("channels").querySelectorAll("li")[1].click(); await wait(300);
check("reading on, or another channel, doesn't write or say it again", !shown() && $("toast").hidden && count("updateUser") === 1, asked.join());
await load();
check("and it is gone for good, without asking anything", !shown() && asked.length === 0, asked.join());

// --- finding it again, and putting it away
$("guide-open").click(); await wait();
check("新手引導 in the menu brings back the end, with what can be done next", text().includes("@orca 回你了，完成") && text().includes("再接一個") && text().includes("開頻道") && $("guide").classList.contains("done"), text());
$("toast").hidden = true; T.messages.push(msg("a2", "Hello again")); await again(); $("channels").querySelectorAll("li")[1].click(); await wait(300);
check("it stays until it is closed, in another channel too", text().includes("@orca 回你了，完成") && $("toast").hidden, text());
await press("關閉"); check("and ✕ puts it away", !shown() && mark() === "off");
$("guide-open").click(); await wait(); await press("知道了"); check("so does 知道了", !shown());
$("guide-open").click(); await wait(); await load(); check("closed or not, it isn't there when the page is loaded again", !shown());
reset(); await load(); await press("先跳過");
check("skipping says where to find it", !shown() && $("toast").textContent.includes("新手引導"), $("toast").textContent);
check("and the empty channel looks as before", !page() && $("messages").querySelector(".empty").textContent.includes("你好"));
check("the account has that, beside what else is in it", mark() === "off" && !pending());
await load(); check("skipped stays skipped", !shown() && asked.length === 0, asked.join());
await device(); check("on another device too", !shown() && asked.length === 0, asked.join());
$("guide-open").click(); await wait();
check("the menu brings it back at the step they are at, and takes the mark back", text().includes("跟內建的 bot 說句話") && mark() === "on", text());
await device(); check("so it goes on, on another device too", shown());
reset(); await load(); const late = hold("spoke"); $("guide-open").click(); await press("先跳過"); await late();
check("put away while the menu was still asking: it stays away", !shown() && mark() === "off");
reset(); await load(); await press("直接接我的 bot");
check("the practice can be left out", $("add-sheet").open);

// --- who doesn't get it
reset(); orca(); T.messages.push(msg("a2", "Hi", { channel_id: "ch2" })); await load();
check("someone whose own bot has said something, in any channel, isn't bothered", !shown() && $("toast").hidden, text());
check("the account gets that once", mark() === "off" && count("updateUser") === 1, asked.join());
T.messages = []; await device(); check("so it stays away when those messages are gone", !shown());
reset(); T.connectors.push(conn("k2", "gone", { status: "revoked" })); await load();
check("nor someone who had one before", !shown());
$("guide-open").click(); await wait(); await load(); check("unless they asked for it", shown());

// --- the same on every device
reset(); orca(); await load();
check("a bot of their own that never said anything: the third step", shown() && $("guide").querySelector("li.now b")?.textContent === "叫它做第一件事", text());
reset(); T.messages.push(msg("a1", "echo: hi", { channel_id: "ch2" })); await load();
check("half way, on another device: the same step, whichever channel they said hello in", text().includes("取個名字"), text());
reset(); store.local.set("botdle.guide.u1", "on hello answer"); await load();
check("the steps that were kept on the device once don't count, and are gone", text().includes("跟內建的 bot 說句話") && $("guide").querySelector("li.now b").textContent.includes("內建") && !pending(), text());
reset(); store.local.set("botdle.guide.u1", "off"); await load();
check("put away before the account knew of it: stays so, and the account gets it", !shown() && mark() === "off" && !pending());
reset(); account[ME] = { guide: "off", name: "Me" }; await load(ME, {});
check("put away on another device: the session kept here doesn't know, the account does", !shown() && count("getUser") === 1 && account[ME].name === "Me", text());

// --- the network fails
reset(); broken.updateUser = true; await load(); await press("先跳過");
check("putting it away can't be sent: it is away all the same, and kept here", !shown() && !mark() && pending() === "off");
account[ME] = { guide: "on" }; await load(); check("still away the next time, whatever the account says", !shown() && pending() === "off");
broken = {}; await load(); check("which sends it again", !shown() && mark() === "off" && !pending());
reset(); broken = { getUser: true, spoke: true }; await load();
check("nothing can be read: someone without a bot of their own sees it", shown());
reset(); orca(); broken = { getUser: true, spoke: true }; await load();
check("and someone with one doesn't", !shown() && !mark());
reset(); hold("getUser"); hold("spoke"); await load();
check("no answer yet: the page is there without it", !shown() && !$("app").hidden && $("loading").hidden && $("messages").querySelector(".empty"));

// --- on a phone, where style.css shows it folded
reset(); T.messages.push(msg("a1", "echo: hi")); await load();
const fold = () => $("guide").querySelector(".guide-fold");
check("the title is a button for what it unfolds, folded at first", fold().tagName === "BUTTON" && fold().getAttribute("aria-expanded") === "false" && $(fold().getAttribute("aria-controls")).textContent.includes("取個名字")
  && $(fold().getAttribute("aria-labelledby")).textContent === "接上你自己的 bot" && !$("guide").classList.contains("open"));
check("nothing to wait for: no dot", !$("guide").querySelector(".guide-head .wait"));
fold().click(); check("pressed, it is unfolded", fold().getAttribute("aria-expanded") === "true" && $("guide").classList.contains("open"));
orca(); await again();
check("and stays so at the next step", text().startsWith("3/3") && fold().getAttribute("aria-expanded") === "true" && $("guide").classList.contains("open"), text());
fold().click(); check("pressed again, it is folded", fold().getAttribute("aria-expanded") === "false" && !$("guide").classList.contains("open"));
await press("請 @orca 介紹自己"); await send();
check("folded, a dot beside the title says that it waits", !!$("guide").querySelector(".guide-head .wait"));
$("guide-open").click(); await wait(); check("asked for in the menu, it comes unfolded", fold().getAttribute("aria-expanded") === "true");

// --- the other ways
reset(); T.agents.push(agent("a2", "orca")); await load();
check("a bot that was named but whose code is gone: goes on with that one", text().includes("@orca 取好名字了"), text());
await press("繼續接 @orca");
check("with its name filled in", $("add-sheet").open && $("connect-handle").value === "orca" && $("connect-name").value === "Orca" && !$("connect-form").hidden);
expires = -5; $("connect-form").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(300);
check("an expired code: says to make a new one", text().includes("過期"), text()); expires = 1800;
for (const [x, what] of [[{ capabilities: ["mcp"], version: "botdle-mcp/1" }, "請它來看 Botdle"], [{ version: "claude-cloud/1", observed_poll_interval_seconds: 3600 }, "隔一段時間才來收訊息"]]) {
  reset(); await load(); T.agents.push(agent("a2", "orca")); T.connectors.push(conn("k2", "a2", x)); T.channel_members.push(member("a2")); await again();
  check(`a bot that won't answer at once: says so (${what})`, text().includes(what), text());
}
reset(); await load(); T.agents.push(agent("a2", "orca")); T.connectors.push(conn("k2", "a2")); T.channel_members.push(member("a2", "ch2")); await again();
await press("請 @orca 介紹自己"); await wait(300);
check("a bot in another channel: goes there first", $("channel-title").textContent.includes("dev") && $("body").value.startsWith("@orca"), $("channel-title").textContent);

// --- a plain member: one step, about calling the bots that are here
// The owner is someone else; `x` is what is different about the bot.
const joinAs = (x = {}, c = {}, role = "member") => { reset();
  T.workspaces = [{ id: WS, name: "Lab", owner_id: "u0" }];
  T.workspace_members = [{ workspace_id: WS, user_id: "u0", role: "owner", display_name: "Ann" }, { workspace_id: WS, user_id: ME, role }];
  T.agents = [agent("a2", "orca", { created_by: "u0", audience: "members", ...x })]; T.connectors = [conn("k2", "a2", c)]; T.channel_members = [member("a2")];
  T.messages = [msg("x", "", { sender_kind: "system", type: "status", meta: { event: "bot_joined", agent_id: "a2", handle: "orca", display_name: "Orca" } })]; };
const memberMark = () => account[ME]?.guide_member, go = () => $("guide").querySelector("button.primary"), listed = () => [...$("guide").querySelectorAll(".guide-bots li")].map((li) => li.textContent);
const HELLO = "跟 @orca 打招呼";
joinAs({ duty: "查資料" }); await load();
check("member: someone new sees one step, in the same place", shown() && page() && !$("guide").querySelector("ol") && text().includes("歡迎來到「Lab」") && text().includes("用 @ 加名字就能叫它"), text());
check("member: with the bots of this channel and what they are for", listed().length === 1 && /Orca @orca.*查資料/.test(listed()[0]), listed().join());
check("member: nothing about connecting a bot", shown() && !text().includes("接") && !text().includes("三步"), text());
check("member: 新手引導 is in the menu", !$("guide-open").hidden);
await press(HELLO);
check("member: the button writes the words and leaves sending to the person", $("body").value.startsWith("@orca 你好") && T.messages.length === 1 && text().includes("按右下角的 ↑ 送出") && !go(), text());
$("composer").dispatchEvent(new w.Event("submit", { cancelable: true }));
check("member: at once, what they sent is to be seen, not a whole page over it", !page() && text().includes("等 @orca 回你"), text());
await wait(300);
check("member: sent, it waits above the messages, with no count of steps", text().includes("等 @orca 回你") && !page() && $("guide").querySelector(".guide-head .wait") && !$("guide").querySelector(".count") && !go(), text());
await load();
check("member: loaded again, it still waits", text().includes("等 @orca 回你"), text());
T.messages.push(msg("a2", "Hi Ann", { reply_to_id: "someone-elses" })); await again();
check("member: an answer to someone else is not the end", shown() && text().includes("等 @orca 回你"), text());
T.messages.push(msg("a2", "Hi", { reply_to_id: T.messages.find((m) => m.sender_user_id === ME).id })); await again();
check("member: the answer to them is: it goes away, and a note says so", !shown() && $("toast").textContent.includes("@orca 回你了"), text() || $("toast").textContent);
check("member: the account has it, apart from the mark of the three steps", memberMark() === "off" && !mark() && !store.local.has("botdle.guide.member.u1"), JSON.stringify(account));
await device(); check("member: gone on another device too, without asking anything", !shown() && memberMark() === "off" && asked.length === 0, asked.join());
$("guide-open").click(); await wait();
check("member: the menu brings the one step back, with its button, though they talked before", shown() && go()?.textContent === HELLO && !text().includes("取個名字"), text());
await again(); check("member: and what was said before doesn't close it", shown() && go()?.textContent === HELLO);
await press(HELLO); $("composer").dispatchEvent(new w.Event("submit", { cancelable: true }));
check("member: the same words again: it waits at once, though they were said before", text().includes("等 @orca 回你") && !go(), text());
await wait(300); T.messages.push(msg("a2", "Hi again")); await again();
check("member: a new answer does, also one that doesn't say what it answers", !shown() && memberMark() === "off", text());
joinAs(); await load(); await press("先跳過"); T.agents = []; T.connectors = []; T.workspace_members[1].role = "admin"; await load();
check("member: made an admin after putting it away, the three steps are there all the same", memberMark() === "off" && shown() && $("guide").querySelectorAll("ol li").length === 3, text());

joinAs(); await load(); await press("先跳過");
check("member: skipping says where to find it, and the account has it", !shown() && $("toast").textContent.includes("新手引導") && memberMark() === "off" && !mark());
await device(); check("member: skipped stays skipped on another device", !shown() && memberMark() === "off" && asked.length === 0, asked.join());
joinAs(); await load(); check("member: only looked at, it is there the next time", memberMark() === "on"); await device(); check("member: ... on another device too", shown());
joinAs(); T.messages.push(msg(ME, "Hi all", { channel_id: "ch2", workspace_id: WS })); await load();
check("member: someone who has long been talking here, in any channel, isn't bothered", !shown() && $("toast").hidden && memberMark() === "off" && !$("guide-open").hidden, text());
joinAs(); T.messages.push(msg(ME, "@orca hi", { channel_id: "ch2", id: "mine" }), msg("a2", "Hi", { channel_id: "ch2", reply_to_id: "mine" })); account[ME] = { guide_member: "on" }; await load();
check("member: answered in another channel while the page was closed: that is the end too", !shown() && memberMark() === "off", text());
joinAs(); broken = { getUser: true, spoke: true }; await load();
check("member: it can't be read whether they talked: not shown, and not put away, but in the menu", !shown() && !memberMark() && !$("guide-open").hidden);
joinAs(); broken.updateUser = true; await load(); await press("先跳過"); const keptOff = store.local.get("botdle.guide.member.u1");
broken = {}; await load(); check("member: put away without a network is kept here, and sent the next time", keptOff === "off" && !shown() && memberMark() === "off" && !store.local.has("botdle.guide.member.u1"));

// What is so is said, and no button leads nowhere.
for (const [name, x, c, says, row] of [
  ["listens only to its owner", { audience: "owner" }, {}, "這裡的 bot 只聽主人的", "只聽主人"],
  ["asleep", {}, { last_poll_at: iso(4000), last_heartbeat_at: iso(4000) }, "現在都沒辦法馬上回應", "離線"],
  ["revoked", {}, { status: "revoked" }, "現在都沒辦法馬上回應", "已中斷連線"],
  ["never started", {}, { last_poll_at: null, last_heartbeat_at: null }, "現在都沒辦法馬上回應", "還沒啟動"],
  ["its model doesn't let it in", {}, { self_status: "model_auth_failed" }, "現在都沒辦法馬上回應", "AI 登入失敗"],
  ["paused by the plan", { plan_pause: "quota" }, {}, "現在都沒辦法馬上回應", "暫停"],
  ["with MCP, which an @ doesn't wake", {}, { capabilities: ["mcp"], version: "botdle-mcp/1" }, "現在都沒辦法馬上回應", "不定時來收"],
]) {
  joinAs(x, c); await load();
  check(`member: a bot that can't be called says so, without a button (${name})`, shown() && text().includes(says) && listed()[0].includes(row) && !go(), text());
}
joinAs(); T.channels[0].paused_at = iso(60); await load();
check("member: a paused channel says so, without a button", shown() && text().includes("這個頻道暫停了") && !go(), text());
T.channels[0].paused_at = null; await again(); check("member: ... and has it once it goes on", go()?.textContent === HELLO, text());
joinAs(); T.channel_members = []; await load();
check("member: no bot in this channel: says so, without a button", shown() && text().includes("這個頻道還沒有 bot") && !go() && !listed().length, text());
joinAs(); T.channels[0].e2e = true; await load();
check("member: a 🔒 channel: says so, without a button", shown() && text().includes("🔒") && !go(), text());
for (const [state, says] of [["ready", "你已經可以在這裡說話"], ["setup", "完成這裡的設定後就能說話"]]) {
  joinAs(); T.channels[0].e2e = true; sealed = state; await load(); await wait(300);
  check(`member: a 🔒 channel says whether it is set up here (${state})`, shown() && text().includes(says) && !go(), text());
  sealed = null;
}
joinAs(); T.channels = []; await load();
check("member: no channel yet: says so, without a button", shown() && text().includes("把你加進頻道") && !go(), text());
joinAs({}, { version: "claude-cloud/1", observed_poll_interval_seconds: 3600 }); await load();
check("member: a bot that comes by once an hour: says that it takes a while", text().includes("隔一段時間才來收訊息") && go()?.textContent === HELLO, text());
T.agents.push(agent("a9", "zebra", { created_by: "u0", audience: "members" })); T.connectors.push(conn("k9", "a9")); T.channel_members.push(member("a9")); await load();
check("member: one that answers at once is offered before it", go()?.textContent === "跟 @zebra 打招呼", text());
joinAs(); await load(); await press(HELLO); await send(); T.messages.push(msg("a2", "Hi", { reply_to_id: T.messages.at(-1).id })); d.dispatchEvent(new w.Event("visibilitychange"));
Object.defineProperty(d, "hidden", { value: true, configurable: true }); await wait(400);
check("member: the answer comes while nobody looks: that is kept until they are back", shown() && $("toast").hidden && memberMark() !== "off", text());
delete d.hidden; await again(); check("member: ... and said then", !shown() && $("toast").textContent.includes("@orca 回你了"), text());
joinAs({ audience: "owner", created_by: ME }); await load(); check("member: a bot of their own listens to them", go()?.textContent === HELLO, text());
joinAs({ human_only: true }); await load(); check("member: one that takes people only does too", go()?.textContent === HELLO, text());
joinAs({ audience: "owner" });
for (const [i, h] of ["seal", "crab", "fish", "whale"].entries()) { T.agents.push(agent(`b${i}`, h, { created_by: "u0", audience: "members" })); T.connectors.push(conn(`c${i}`, `b${i}`, i === 3 ? {} : { last_poll_at: iso(9000), last_heartbeat_at: iso(9000) })); T.channel_members.push(member(`b${i}`)); }
T.channel_members.at(-1).duty = "只在這裡做的事"; await load();
check("member: of several, the button is for the one that listens and is there, listed first", go()?.textContent === "跟 @whale 打招呼" && listed()[0].includes("whale") && listed()[0].includes("只在這裡做的事"), text());
check("member: a long list is cut, and says how many more", listed().length === 5 && listed()[4] === "還有 1 個", listed().join("|"));
joinAs(); await load(); await press(HELLO); await send();
T.message_state_log.push({ id: 1, channel_id: "ch1", message_id: T.messages.at(-1).id, connector_id: null, state: "failed", reason_code: "budget_exceeded", detail: { agent_id: "a2" }, at: iso() }); await again();
check("member: what they sent failed: says so instead of waiting", text().includes("原因寫在你那則訊息下面") && !$("guide").querySelector(".wait") && !go(), text());
T.message_state_log.push({ id: 2, channel_id: "ch1", message_id: T.messages.at(-1).id, connector_id: "k2", state: "replied", detail: { reaction: "👍" }, at: iso() }); await again();
check("member: answered with only an emoji: that is an answer", !shown() && memberMark() === "off", text());
joinAs(); await load(); T.workspace_members[1].role = "admin"; await again(); await wait();
check("member: made an admin while it is open: the three steps instead", shown() && !text().includes("歡迎來到「Lab」") && text().includes("叫它做第一件事"), text());
T.workspace_members[1].role = "member"; await again(); await wait();
check("member: and the other way round", text().includes("歡迎來到「Lab」") && !text().includes("叫它做第一件事"), text());
joinAs({ duty: "查資料" }); store.local.set("botdle.lang", "en"); await load();
check("member: in English", text().includes("Welcome to “Lab”") && text().includes("Say hello to @orca") && !/[\u4e00-\u9fff]/.test(text().replace("查資料", "")), text());

// --- nothing is left for the next person
reset(); store.session.set("botdle.connect", JSON.stringify({ user: "u2", handle: "theirs", code: "bdd_theirs", expiresAt: iso(-900) })); await load();
check("another person's code is not shown, and not kept", !text().includes("theirs") && !store.session.has("botdle.connect"));
// The first one's bot has answered, which is only read once the next one is signing in.
const next = (meta = {}) => authCb("SIGNED_IN", { access_token: "jwt2", user: { id: "u2", email: "u2@example.com", user_metadata: meta } });
reset(); orca(); T.messages.push(msg("a2", "Hi")); const answer = hold("spoke"); await load();
authCb("SIGNED_OUT", null); hold("hub"); next(); await answer();
check("an answer that comes late changes nothing for the next person", !asked.includes("updateUser") && !store.local.has("botdle.guide.u2"), asked.join());
reset(); T.messages.push(msg("a1", "echo: hi")); await load(); $("guide").querySelector(".guide-fold").click();
authCb("SIGNED_OUT", null); check("signed out, it is gone", !shown());
hold("getUser"); next(); await wait();
check("the next person doesn't get the first one's steps meanwhile", $("me-mail").textContent === "u2@example.com" && !$("app").hidden && !shown(), text());
reset(); orca(); await load(); authCb("SIGNED_OUT", null); hold("hub"); next();
T.messages.push(msg("a2", "Hi")); await again();
check("nor is the end of the first one's steps theirs", !asked.includes("updateUser") && !$("toast").textContent.includes("完成"), asked.join());

for (const [lang, more] of [["zh-Hant", ["設定", "說明", "新手引導"]], ["en", ["Settings", "Help", "Getting started"]]]) {
  const { text } = (await import(`../locales/${lang}.js`)).default;
  check(`${lang}: skipping says where to find it again, by the names that are there`, more.every((x) => text["guide.skipped"].includes(x)) && more[1] === text["set.help"] && more[2] === text["guide.open"], text["guide.skipped"]);
}
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
