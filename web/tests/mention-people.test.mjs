// Calling people with @: who is listed, what goes to the hub for a name that was picked, and how a message that
// calls someone is drawn. web/app.js with a mocked Supabase client; bots in the list are in mention-picker.test.mjs.
//   cd web/tests && npm install jsdom@25 && node mention-people.test.mjs
// Some of it outlives the page, so each page here is a new JSDOM with its own copy of the code, as in signout.test.mjs.
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const read = (f) => fs.readFileSync(dir + f, "utf8");
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(10)) if (f()) return true; return false; };
const results = [];
const check = (n, ok, info = "") => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${typeof info === "string" ? info : JSON.stringify(info)}`}`); };

// ---- who there is ----
const id = (n) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
const WS = "ws1", [ME, ANN, BO, CAT, SAM1, SAM2, ZED, ORCA, ALL, TWIN1, TWIN2, NONAME] = Array.from({ length: 12 }, (_, i) => id(i + 1));
const CROWD = Array.from({ length: 11 }, (_, i) => id(i + 101));
const human = (user_id, display_name, role = "member", created_at = "2026-01-05T12:00:00Z") => ({ workspace_id: WS, user_id, display_name, role, created_at });
const inside = (channel_id, ...who) => who.map((user_id) => ({ id: `${channel_id}-${user_id}`, kind: "human", user_id, agent_id: null, channel_id }));
const bots = (channel_id, ...who) => who.map((agent_id) => ({ id: `${channel_id}-${agent_id}`, kind: "agent", agent_id, user_id: null, channel_id }));
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const online = (agent_id, x = {}) => ({ id: `k-${agent_id}`, agent_id, workspace_id: WS, mode: "polling", status: "connected", self_status: "idle", capabilities: [], version: "botdle-py/0.5.0", paired_at: iso(9000), last_heartbeat_at: iso(1), last_poll_at: iso(1), observed_poll_interval_seconds: 10, ...x });
const channel = (cid, name, x = {}) => ({ id: cid, name, workspace_id: WS, hop_limit: 10, ...x });
const team = () => ({
  channels: [channel("ch1", "general"), channel("ch2", "people"), channel("ch3", "crowd"), channel("ch4", "sealed", { e2e: true }), channel("ch5", "stopped", { paused_at: iso(60) })],
  workspace_members: [human(ME, "Wei", "owner"), human(ANN, "Ann Lee", "admin"), human(BO, "小明"), human(CAT, "Cat"), human(SAM1, "Sam", "member", "2026-02-03T12:00:00Z"), human(SAM2, "sam", "member", "2026-03-04T12:00:00Z"),
    human(ZED, "😀 Zed@home"), human(ORCA, "orca"), human(ALL, "all"), human(TWIN1, "Kim", "member", "2026-04-05T11:00:01Z"), human(TWIN2, "Kim", "member", "2026-04-05T12:00:02Z"), human(NONAME, null),
    ...CROWD.map((u, i) => human(u, `Guest ${String(i + 1).padStart(2, "0")}`))],
  agents: [["a1", "orca", "小虎鯨"], ["a2", "muse", "Muse"]].map(([aid, handle, display_name]) => ({ id: aid, handle, display_name, workspace_id: WS, created_by: ME })),
  connectors: [online("a1"), online("a2")],
  channel_members: [...bots("ch1", "a1", "a2"), ...inside("ch1", ME, BO, SAM1, SAM2, ZED, ORCA, ALL, TWIN1, TWIN2, NONAME), ...inside("ch2", BO), ...inside("ch3", ...CROWD), ...bots("ch4", "a1"), ...inside("ch4", ME, BO), ...bots("ch5", "a1"), ...inside("ch5", ORCA)],
  messages: [], message_state_log: [], delivery_events: [], approvals: [], task_assignments: [],
});

// ---- the page ----
// A phone: it has the @ button.
globalThis.matchMedia = (q) => ({ matches: /hover: none|min-width: 360px/.test(q), addEventListener() {} });
// The files as they are, without import and export, each in its own function.
const words = (f) => `(() => { ${read(`locales/${f}.js`).replace("export default", "return")} })()`;
const i18n = read("i18n.js").replace(/^import zhHant.*$/m, () => `const zhHant = ${words("zh-Hant")};`).replace(/^import en .*$/m, () => `const en = ${words("en")};`).replace(/^export /gm, "");
const names = /^import \{([^}]*)\} from "\.\/i18n\.js/m.exec(read("app.js"))[1], faceNames = /^import \{([^}]*)\} from "\.\/faces\.js/m.exec(read("app.js"))[1];
const faces = read("faces.js").replace(/^export /gm, "");
const app = read("app.js").replace(/^import \{ createClient \}.*$/m, "").replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "/api";')
  .replace(/^import \{[^}]*\} from "\.\/i18n\.js.*$/m, () => `const {${names}} = (() => { ${i18n}; return {${names}}; })();`)
  .replace(/^import \{[^}]*\} from "\.\/faces\.js.*$/m, () => `const {${faceNames}} = (() => { ${faces}; return {${faceNames}}; })();`).replace(/import\("\.\/[^)]*\)/g, "Promise.resolve(null)")
  .replaceAll("import.meta.url", '"https://x.example/app.js"'); // it runs as a plain script here
const html = read("index.html").replace(/<script[^>]*><\/script>/g, "");

// What private.messages_people makes of a text: names in the place of the ids, and where they stand.
function noted(T, body) {
  const places = []; let text = "";
  for (const part of body.split(/(<@[0-9a-f-]{36}>)/)) {
    const who = /^<@(.{36})>$/.exec(part)?.[1], says = who ? `@${(T.workspace_members.find((p) => p.user_id === who)?.display_name ?? "member").replaceAll("@", "＠")}` : part;
    if (who) places.push({ id: who, at: [...text].length, len: [...says].length });
    text += says;
  }
  return { body: text, mentioned_people: places };
}
// tab: what the page before left in this tab. next: how the hub answers the next message, once: an error, or a promise of its answer.
async function open(T, { tab = [], lang = "zh-Hant", user = ME } = {}) {
  const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window, d = w.document, $ = (x) => d.getElementById(x);
  const P = { T, w, $, inserts: [], next: null, reloaded: null };
  w.localStorage.setItem("botdle.lang", lang);
  for (const [k, v] of tab) w.sessionStorage.setItem(k, v);
  w.HTMLDialogElement.prototype.showModal = w.HTMLDialogElement.prototype.show = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { if (this.open) { this.open = false; this.dispatchEvent(new w.Event("close")); } };
  w.Element.prototype.scrollIntoView = () => {};
  const location = { get href() { return w.location.href; }, get hash() { return w.location.hash; }, set hash(to) { w.location.hash = to; }, get search() { return w.location.search; }, get pathname() { return w.location.pathname; }, get origin() { return w.location.origin; },
    reload() { P.reloaded = Object.entries(w.sessionStorage); } };
  const from = (t) => {
    // Only the columns that were asked for, of what is in the row; `body:body_text` is the body. Not where another table is read along.
    let columns = null;
    const cut = (r) => (columns ? Object.fromEntries(columns.filter((c) => c in r).map((c) => [c, r[c]])) : r);
    const test = [], q = { then: (ok, no) => { const rows = structuredClone(T[t] ?? []).filter((r) => test.every((f) => f(r))).map(cut); return Promise.resolve({ data: ["messages", "message_state_log"].includes(t) ? rows.reverse() : rows, error: null }).then(ok, no); } };
    for (const m of ["order", "limit", "gte", "is", "gt", "lte", "neq"]) q[m] = () => q;
    q.select = (what = "*") => { columns = /[*(]/.test(what) ? null : what.split(",").map((c) => c.trim().split(":")[0]); return q; };
    q.eq = (k, v) => { test.push((r) => !(k in r) || r[k] === v); return q; };
    q.in = (k, v) => { test.push((r) => !(k in r) || v.includes(r[k])); return q; };
    q.insert = (row) => { q.then = async (ok, no) => {
      P.inserts.push(row);
      const error = await P.next; P.next = null;
      if (!error) T.messages.push({ id: `real-${T.messages.length}`, type: "text", hop: 0, reply_to_id: null, attachments: [], meta: {}, sender_agent_id: null, created_at: iso(), ...row, ...noted(T, row.body) });
      return Promise.resolve({ data: null, error }).then(ok, no);
    }; return q; };
    return q;
  };
  let tell;
  const session = { access_token: "jwt", user: { id: user, email: "me@example.com", user_metadata: {} } };
  const createClient = () => ({ from, removeChannel() {}, realtime: { setAuth: async () => {} }, channel: () => { const c = { on: () => c, subscribe: () => c }; return c; }, rpc: async (fn) => ({ data: fn === "e2e_access" ? { open: false, keys: false, plan: null } : [], error: null }),
    auth: { initialize: async () => ({ error: null }), onAuthStateChange: (f) => { tell = f; }, getUser: async () => ({ data: { user: session.user }, error: null }), updateUser: async () => ({ data: {}, error: null }), signOut: async () => ({ error: null }) } });
  const fetch = async () => ({ ok: true, status: 200, json: async () => ({ workspace: { id: WS, name: "W", owner_id: T.workspace_members.find((p) => p.role === "owner")?.user_id } }), text: async () => "" });
  const g = { document: d, window: w, location, history: w.history, localStorage: w.localStorage, sessionStorage: w.sessionStorage, Node: w.Node, navigator: { languages: ["en"], platform: "" }, fetch, createClient, setInterval: () => 0 };
  new Function(...Object.keys(g), `"use strict"; ${app}`)(...Object.values(g));
  tell("INITIAL_SESSION", session);
  await until(() => !$("app").hidden); await wait(250);

  const box = $("body"), list = $("mention-list");
  const options = () => (list.hidden ? [] : [...list.querySelectorAll("[role=option]")]);
  const input = () => box.dispatchEvent(new w.Event("input", { bubbles: true }));
  Object.assign(P, { box, list, options,
    // The text as it is after a change; "|" is where the caret is then.
    type: (text) => { const at = text.includes("|") ? text.indexOf("|") : text.length; box.focus(); box.value = text.replace("|", ""); box.setSelectionRange(at, at); input(); },
    now: () => `${box.value.slice(0, box.selectionStart)}|${box.value.slice(box.selectionStart)}`,
    listed: () => options().map((o) => o.dataset.id), row: (who) => options().find((o) => o.dataset.id === `person:${who}`),
    // Goes on typing at the caret, and takes this one from the list.
    pick: (text, who) => { box.setRangeText(text, box.selectionStart, box.selectionEnd, "end"); input(); P.row(who).click(); },
    more: (text) => { box.setRangeText(text, box.selectionStart, box.selectionEnd, "end"); input(); },
    note: () => ($("all-note").hidden ? "" : $("all-note").textContent),
    submit: async () => { $("composer").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(); },
    // What the hub is told.
    sent: async () => { const n = P.inserts.length; await P.submit(); return P.inserts.length === n + 1 ? P.inserts[n].body : `${P.inserts.length - n} messages went out`; },
    go: async (name) => { [...d.querySelectorAll("#channels button")].find((b) => b.textContent.includes(name)).click(); await until(() => $("channel-title").textContent.includes(name)); await wait(250); },
    refresh: async () => { w.dispatchEvent(new w.Event("online")); await wait(500); },
    msg: (mid) => d.querySelector(`#messages [data-id="${mid}"]`) });
  return P;
}
const at = (who) => `<@${who}>`;
const same = (a, b) => [...a].sort().join() === [...b].sort().join();

// ===== who is listed =====
{
  const P = await open(team()), { type, listed, row } = P, inCh1 = [ANN, BO, SAM1, SAM2, ZED, ORCA, ALL, TWIN1, TWIN2, NONAME];
  type("@");
  const all = listed(), first = all.findIndex((x) => x.startsWith("person:"));
  check("@ lists all, the bots, and after them the people", all.slice(0, first).join() === "all,orca,muse" && all.slice(first).every((x) => x.startsWith("person:")), all);
  check("those who can read this channel: with a row of their own, or an admin without one", same(all.slice(first), inCh1.map((u) => `person:${u}`)), all);
  check("not a member who is not in it, and not you", !row(CAT) && !row(ME), all);
  check("a person has the letter of their name and says what they are here, not a face and a handle", row(BO).querySelector(".person")?.textContent === "小" && !row(BO).querySelector(".face, svg") && row(BO).textContent.includes("人・成員") && row(ANN).textContent.includes("人・管理員") && !row(BO).textContent.includes("@"), row(BO).outerHTML);
  const bot = P.options().find((o) => o.dataset.id === "orca");
  check("a bot has its face and its handle", !bot.querySelector(".person") && bot.textContent.includes("@orca") && !bot.textContent.includes("人・"), bot.outerHTML);
  check("without a name: a member, by the letter for that", row(NONAME).textContent.includes("成員") && row(NONAME).querySelector(".person").textContent === "人", row(NONAME).textContent);
  check("two who are called the same: the day they joined, small letters or not", row(SAM1).textContent.includes("2026年2月3日 加入") && row(SAM2).textContent.includes("2026年3月4日 加入"), `${row(SAM1).textContent} / ${row(SAM2).textContent}`);
  check("on the same day: the time too", row(TWIN1).textContent !== row(TWIN2).textContent && /:\d\d:01 2026年4月5日/.test(row(TWIN1).textContent) && /:\d\d:02 2026年4月5日/.test(row(TWIN2).textContent), `${row(TWIN1).textContent} / ${row(TWIN2).textContent}`);
  check("nobody else has a day", !row(BO).textContent.includes("加入"), row(BO).textContent);
  for (const [text, want] of [["@小", ["orca", `person:${BO}`]], ["@明", [`person:${BO}`]], ["@SAM", [SAM1, SAM2].map((u) => `person:${u}`)], ["@lee", [`person:${ANN}`]], ["＠ｓａｍ", [SAM1, SAM2].map((u) => `person:${u}`)], ["@cat", []], ["@wei", []]]) {
    type(text); check(`${text} finds ${want.length ? want.length : "nobody"}`, same(listed(), want), listed());
  }
  type("@小"); check("a bot that is called so comes before a person who is, also by its name", listed().join() === `orca,person:${BO}`, listed());
  type("@orca"); check("a bot and a person of one name are both there, the bot first", listed().join() === `orca,person:${ORCA}`, listed());
  type(""); P.$("at-btn").click();
  check("the @ button opens it with the people in it", !P.$("at-btn").hidden && !!row(BO), listed());

  await P.go("people");
  check("a channel with people and no bot has the @ button too", !P.$("at-btn").hidden);
  type("@"); check("and a list, without all", same(listed(), [ANN, BO].map((u) => `person:${u}`)), listed());
  await P.go("sealed"); type("@");
  check("in a 🔒 channel only its bots: the hub can't call anyone there", listed().join() === "orca", listed());
  type("");
}
{
  const T = team(); T.workspace_members = T.workspace_members.slice(0, 1); T.channel_members = inside("ch1", ME);
  const P = await open(T); P.type("@");
  check("nobody but you: no list, and no button", P.list.hidden && P.$("at-btn").hidden, P.listed());
}

// ===== a name of more than letters =====
{
  const T = team(); T.workspace_members.find((p) => p.user_id === BO).display_name = "กุ้ง_2-x";
  const P = await open(T);
  P.type("@ก|ุ้ง_2-x"); P.row(BO).click();
  check("marks, digits, _ and - are part of a name too", P.now() === "@กุ้ง_2-x |" && await P.sent() === at(BO), P.now());
}

// ===== what goes to the hub =====
{
  const P = await open(team()), { type, pick, more, now, note, sent } = P;
  type("請 "); pick("@小明", BO);
  check("picking someone puts their name in, with a space", now() === "請 @小明 |", now());
  check("and says who will be told", note() === "會通知 小明。", note());
  more("看一下");
  check("to the hub goes the id, in the place of the name", await sent() === `請 ${at(BO)} 看一下`, P.inserts.at(-1)?.body);
  check("then nobody is to be told any more", note() === "" && P.box.value === "", note());
  type("@小明 看一下");
  check("a name written by hand is a text: nobody is told, and it says nothing", note() === "" && await sent() === "@小明 看一下", P.inserts.at(-1)?.body);
  type("@小明 和 "); pick("@小", BO);
  check("beside one that was picked, too", await sent() === `@小明 和 ${at(BO)}`, P.inserts.at(-1)?.body);

  type(""); pick("@sam", SAM2); pick("@sam", SAM1);
  check("two of one name: the note tells them apart, in the order of the text", note() === "會通知 sam（2026年3月4日 加入）、Sam（2026年2月3日 加入）。", note());
  check("and each goes by their own id", await sent() === `${at(SAM2)} ${at(SAM1)}`, P.inserts.at(-1)?.body);
  type(""); pick("@小", BO); pick("@小", BO);
  check("the same one twice is told once", note() === "會通知 小明。" && await sent() === `${at(BO)} ${at(BO)}`, note());

  // ---- the text changes around them ----
  const edited = async (what, start, change, want) => { start(); type(change); const told = note(), body = await sent(); check(what, body === want, `${body} | ${told}`); return told; };
  const one = () => { type(""); pick("@小", BO); more("早"); };
  await edited("words put before a name", one, "你好，|@小明 早", `你好，${at(BO)} 早`);
  await edited("an emoji put before it", one, "👩‍🚀😀|@小明 早", `👩‍🚀😀${at(BO)} 早`);
  await edited("words behind it", one, "@小明 早安|", `${at(BO)} 早安`);
  await edited("words right behind it, as Chinese is written", one, "@小明早|", `${at(BO)}早`);
  check("a letter changed in it: only a word now, and the note goes", await edited("changed inside, it is a text", one, "@小民| 早", "@小民 早") === "");
  await edited("a letter put into it as well", one, "@小王|明 早", "@小王明 早");
  await edited("and its @ taken away", one, "|小明 早", "小明 早");
  await edited("spaces and lines around all of it", () => { one(); more(" \n"); }, "  \n|@小明 早 \n", `${at(BO)} 早`);
  one(); type("@小民| 早"); type("@小明| 早");
  check("written right again it stays a text", await sent() === "@小明 早", P.inserts.at(-1)?.body);
  one(); type(""); type("@小明 早");
  check("nor does it come back after the box was emptied", await sent() === "@小明 早", P.inserts.at(-1)?.body);

  // The two Kims read the same: only where the caret is says which one went.
  const kims = () => { type(""); pick("@kim", TWIN1); pick("@kim", TWIN2); };
  await edited("two that read the same, the first taken out", kims, "|@Kim ", at(TWIN2));
  await edited("or the second", kims, "@Kim |", at(TWIN1));
  await edited("one letter of the first", kims, "@Ki| @Kim ", `@Ki ${at(TWIN2)}`);
  await edited("one letter of the second", kims, "@Kim @Ki| ", `${at(TWIN1)} @Ki`);
  await edited("another one written before both", kims, "@Kim |@Kim @Kim ", `@Kim ${at(TWIN1)} ${at(TWIN2)}`);

  // ---- names of every kind ----
  type("😀 "); pick("@zed", ZED);
  check("a space, an emoji and an @ in a name: the @ is a full-width one, as at the hub", now() === "😀 @😀 Zed＠home |", now());
  more("好"); check("and it goes as one id", await sent() === `😀 ${at(ZED)} 好`, P.inserts.at(-1)?.body);
  type("請"); pick("＠小", BO);
  check("after a full-width ＠", now() === "請@小明 |" && await sent() === `請${at(BO)}`, P.inserts.at(-1)?.body);
  type("＠orca ＠小明 "); pick("@小", BO);
  check("a bot written with ＠ beside them is still woken", await sent() === `@orca ＠小明 ${at(BO)}`, P.inserts.at(-1)?.body);

  // ---- picking with the caret inside a name that is only typed ----
  for (const [text, who, want] of [["@小|明", BO, `${at(BO)}`], ["@小|明 早", BO, `${at(BO)} 早`], ["@s|am", SAM1, `${at(SAM1)}`], ["@小|心", BO, `${at(BO)} 心`]]) {
    type(text); P.row(who).click();
    check(`${text}: the rest of the name goes, another word stays`, await sent() === want, P.inserts.at(-1)?.body);
  }

  // ---- picking once more, with the caret in a name that is there ----
  const inName = (at) => { P.box.setSelectionRange(at, at); P.box.dispatchEvent(new P.w.Event("click", { bubbles: true })); };
  one(); inName(2); P.row(BO).click();
  check("the same one again: once, and the text whole", P.box.value === "@小明 早" && await sent() === `${at(BO)} 早`, P.inserts.at(-1)?.body);
  type(""); pick("@kim", TWIN1); inName(2); P.row(TWIN2).click();
  check("another one of the same name: that one now, and only that one", (note().match(/Kim/g) ?? []).length === 1 && await sent() === at(TWIN2), note() || P.inserts.at(-1)?.body);
  type(""); pick("@orca", ORCA); inName(2); P.options().find((o) => o.dataset.id === "orca").click();
  check("the bot in the place of a person called as it is", note() === "" && await sent() === "@orca", note() || P.inserts.at(-1)?.body);

  // ---- people who are called as a bot is ----
  const told = (text, who) => { type(""); pick(text, who); return note(); };
  check("someone called all: nothing about the bots", told("@all", ALL) === "會通知 all。", note());
  check("and by id, so that no bot reads it", await sent() === at(ALL), P.inserts.at(-1)?.body);
  type("@all "); check("while @all written by hand wakes them", note() === "@all 會叫醒這個頻道的 2 個 bot。", note());
  pick("@小", BO); check("both in one message: both are said", note() === "@all 會叫醒這個頻道的 2 個 bot。\n會通知 小明。", note());
  type("");
  await P.go("stopped"); type("@orca ");
  check("in a paused channel a bot's name warns", note().startsWith("@orca 收不到這則訊息") && P.$("all-note").classList.contains("warn"), note());
  check("a person's of the same name doesn't", told("@orca", ORCA) === "會通知 orca。" && !P.$("all-note").classList.contains("warn"), note());
  type("");

  // ---- more than a message can call ----
  await P.go("crowd");
  for (const u of CROWD.slice(0, 10)) pick("@guest", u);
  check("ten people are all told", note().includes("Guest 10") && !note().includes("最多"), note());
  pick("@guest", CROWD[0]);
  check("one of them again is no eleventh", !note().includes("最多"), note());
  pick("@guest", CROWD[10]);
  check("the eleventh is not, and it says so", !note().includes("Guest 11") && note().endsWith("一則訊息最多通知 10 人，其餘只是文字。"), note());
  P.next = new Promise(() => {}); await P.submit();
  check("nor is it marked in the message", P.$("messages").querySelectorAll(".at-person").length === 11 && [...P.$("messages").querySelectorAll(".at-person")].every((n) => n.textContent !== "@Guest 11"), P.$("messages").querySelectorAll(".at-person").length);
}

// ===== while it is on its way, and when it is not =====
{
  const T = team(); T.messages = [{ id: "hello", channel_id: "ch1", sender_kind: "agent", sender_agent_id: "a1", sender_user_id: null, type: "text", body: "hi", created_at: iso(60), hop: 1, reply_to_id: null, attachments: [], meta: {} }];
  const P = await open(T), { type, pick, more, now, sent } = P, last = () => [...P.$("messages").querySelectorAll(".msg")].at(-1);
  let answer; P.next = new Promise((r) => { answer = r; });
  type("😀 "); pick("@小", BO); more("看"); await P.submit();
  check("on its way it reads as it will: the name, marked, and no id", last().querySelector(".text").textContent === "😀 @小明 看" && last().querySelector(".at-person")?.textContent === "@小明" && !last().textContent.includes("<@"), last().innerHTML);
  answer(Object.assign(new Error("new row violates row-level security policy"), { code: "42501" })); await until(() => last().classList.contains("failed"));
  const back = () => [...last().querySelectorAll("button")].find((b) => b.textContent === "放回輸入框").click();
  type("另外 "); pick("@ann", ANN); back(); await wait();
  check("not sent and taken back: before what was typed since", P.box.value.trim() === "😀 @小明 看\n另外 @Ann Lee", P.box.value);
  check("both still call who they called", P.note() === "會通知 小明、Ann Lee。" && await sent() === `😀 ${at(BO)} 看\n另外 ${at(ANN)}`, P.inserts.at(-1)?.body);

  // ---- answering a bot puts its name in front ----
  const reply = () => P.msg("hello").querySelector(".reply-btn").click();
  type(""); pick("@小", BO); more("也看"); reply();
  check("answering a bot puts its name before the text", P.box.value === "@orca @小明 也看", P.box.value);
  check("and the person is still called", await sent() === `@orca ${at(BO)} 也看`, P.inserts.at(-1)?.body);
  type(""); pick("@小", BO); more("也看"); reply(); P.$("reply-to").querySelector("button").click();
  check("the answer called off: the bot's name goes, the person stays", P.box.value === "@小明 也看" && await sent() === `${at(BO)} 也看`, P.inserts.at(-1)?.body);
  type(""); pick("@orca", ORCA); reply();
  check("a person called as the bot is doesn't stand for it", await sent() === `@orca ${at(ORCA)}`, P.inserts.at(-1)?.body);

  // ---- another channel, another page ----
  type("留著 "); pick("@sam", SAM2); await P.go("people");
  check("what was called stays with its channel", P.note() === "" && P.box.value === "", P.note());
  type(""); pick("@小", BO); await P.go("general");
  check("and is there when that is opened again", now().startsWith("留著 @sam ") && P.note().includes("2026年3月4日"), now());
  check("with the same person", await sent() === `留著 ${at(SAM2)}`, P.inserts.at(-1)?.body);
  await P.go("people"); check("the other channel's too", await sent() === at(BO), P.inserts.at(-1)?.body);
  await P.go("general");

  type("更新前 "); pick("@kim", TWIN2); more("好嗎");
  const ask = Object.assign(new P.w.Event("botdle:reload", { cancelable: true }), { asked: true });
  check("the page may load again for a new version", P.$("body").ownerDocument.dispatchEvent(ask));
  const Q = await open(T, { tab: Object.entries(P.w.sessionStorage) });
  check("the text is there after it", Q.box.value === "更新前 @Kim 好嗎" && /會通知 Kim（\d+:\d\d:02 2026年4月5日 加入）。/.test(Q.note()), `${Q.box.value} ${Q.note()}`);
  check("and calls the same person", await Q.sent() === `更新前 ${at(TWIN2)} 好嗎`, Q.inserts.at(-1)?.body);
}
{
  // The page is loaded again: what is in the box, and a message that is still on its way.
  const T = team(), P = await open(T);
  P.next = new Promise(() => {}); P.type("路上 "); P.pick("@kim", TWIN1); await P.submit(); await until(() => P.inserts.length === 1);
  P.type("還沒送 "); P.pick("@kim", TWIN2); P.more("草稿"); P.w.dispatchEvent(new P.w.Event("pagehide"));
  const Q = await open(T, { tab: Object.entries(P.w.sessionStorage) }); await until(() => Q.inserts.length === 1);
  check("loaded again: the message on its way goes on, and calls the same person", Q.inserts[0]?.body === `路上 ${at(TWIN1)}` && Q.inserts[0].idempotency_key === P.inserts[0].idempotency_key, JSON.stringify(Q.inserts));
  check("and so does the draft", Q.box.value === "還沒送 @Kim 草稿" && await Q.sent() === `還沒送 ${at(TWIN2)} 草稿`, `${Q.box.value} ${Q.inserts.at(-1)?.body}`);
}
{
  // The page opens again by itself when someone is no longer in this workspace.
  const T = team(), P = await open(T), all = T.workspace_members;
  P.type("先前 "); P.pick("@kim", TWIN1); P.next = Object.assign(new Error("no"), { code: "42501" }); await P.submit(); await until(() => P.$("messages").querySelector(".failed"));
  P.type("😀 "); P.pick("@kim", TWIN2); P.more("草稿");
  T.workspace_members = all.filter((p) => p.user_id !== ME); await P.refresh(); T.workspace_members = all;
  check("the page opens again in another workspace", !!P.reloaded);
  const Q = await open(T, { tab: P.reloaded ?? [] }), body = await Q.sent();
  check("the draft and the one that was not sent come along, each with who it calls", body === `😀 ${at(TWIN2)} 草稿\n先前 ${at(TWIN1)}`, body);
}

// ===== who left the channel before it went out =====
{
  const T = team(), P = await open(T), { type, pick, more, sent } = P, last = () => [...P.$("messages").querySelectorAll(".msg")].at(-1);
  const leaves = (u, ch) => { T.channel_members = T.channel_members.filter((m) => m.user_id !== u || m.channel_id !== ch); };
  type(""); pick("@小", BO); more("和 "); pick("@sam", SAM1);
  leaves(BO, "ch1"); await P.refresh();
  check("the line over the box names only who still gets it", /^會通知 Sam（[^、]*）。$/.test(P.note()), P.note());
  check("who left is a name in the text, and no id is shown", await sent() === `@小明 和 ${at(SAM1)}`, P.inserts.at(-1)?.body);
  type(""); pick("@sam", SAM2); leaves(SAM2, "ch1");
  check("also when the page has not heard of it yet", await sent() === "@sam", P.inserts.at(-1)?.body);
  type(""); pick("@orca", ORCA); leaves(ORCA, "ch1");
  check("their name does not wake the bot that has it", await sent() === "＠orca", P.inserts.at(-1)?.body);
  type(""); pick("@ann", ANN); check("an admin needs no row of their own", await sent() === at(ANN), P.inserts.at(-1)?.body);
  // Not sent, and sent again after a while: by its own channel, whichever is open.
  await P.go("people"); type(""); pick("@小", BO); more("在嗎");
  P.next = Object.assign(new Error("no"), { code: "42501" }); await P.submit(); await until(() => last().classList.contains("failed"));
  const again = [...last().querySelectorAll("button")].find((b) => b.textContent === "重送"), n = P.inserts.length;
  await P.go("general"); again.click(); await until(() => P.inserts.length > n);
  check("sent again from another channel, where they are not: they are called", P.inserts.at(-1)?.body === `${at(BO)} 在嗎` && P.inserts.at(-1).channel_id === "ch2", P.inserts.at(-1));
  await P.go("people"); type(""); pick("@小", BO); more("還在嗎");
  P.next = Object.assign(new Error("no"), { code: "42501" }); await P.submit(); await until(() => last().classList.contains("failed"));
  leaves(BO, "ch2"); [...last().querySelectorAll("button")].find((b) => b.textContent === "重送").click(); await wait(100);
  check("sent again after they left: a name", P.inserts.at(-1)?.body === "@小明 還在嗎", P.inserts.at(-1)?.body);
}
// ===== what an input method does =====
{
  const P = await open(team()), { box, type, pick } = P;
  type(""); pick("@小", BO);
  // Letters before the name, and undone: the browser may leave a selection that reaches past the name.
  const set = (text, from, to) => { box.value = text; box.setSelectionRange(from, to); box.dispatchEvent(new P.w.Event("input", { bubbles: true })); };
  set("ㄋ@小明 ", 0, 5); set("@小明 ", 0, 4);
  check("written before the name and undone, the name still calls", P.note() === "會通知 小明。" && await P.sent() === at(BO), P.inserts.at(-1)?.body);
}
// ===== what the page reads first has the day too =====
{
  const people = (f) => /people:workspace_members\(([^)]*)\)/.exec(read(f))?.[1];
  check("with everything else, in both places", people("app.js")?.includes("created_at") && people("app.js") === people("early.js"), [people("app.js"), people("early.js")]);
}

// ===== the first steps don't take a person for the bot they ask for =====
for (const role of ["owner", "member"]) {
  const T = team(); T.channels = [channel("ch1", "general")];
  T.workspace_members = [human(ME, "Wei", role), human(ANN, "Ann Lee", role === "owner" ? "admin" : "owner"), human(ORCA, "orca")];
  T.agents = T.agents.slice(0, 1); T.connectors = [online("a1", { capabilities: ["echo", "hosted"], version: "hosted-echo/1" })]; T.channel_members = [...bots("ch1", "a1"), ...inside("ch1", ME, ORCA)];
  const P = await open(T), says = () => (P.$("guide").hidden ? "" : P.$("guide").querySelector("[role=status]")?.textContent ?? "");
  const before = says();
  check(`${role}: the first steps say to greet the bot`, before.includes("@orca"), before);
  P.type("@orca 嗨"); check(`${role}: with its name in the box they see it`, says().startsWith("寫好了"), says());
  P.type(""); P.pick("@orca", ORCA);
  check(`${role}: a person of that name is not it`, says() === before, says());
  P.next = new Promise(() => {}); await P.submit();
  check(`${role}: nor on its way`, says() === before, says());
  T.messages.push({ id: "there", channel_id: "ch1", workspace_id: WS, sender_kind: "human", sender_user_id: ME, sender_agent_id: null, type: "text", hop: 0, reply_to_id: null, attachments: [], meta: {}, created_at: iso(-1), idempotency_key: P.inserts.at(-1)?.idempotency_key, ...noted(T, at(ORCA)) });
  await P.refresh();
  check(`${role}: nor once it is there`, says() === before && !!P.msg("there"), says());
}

// ===== how it is drawn =====
const FAR = "\u{100000}", FAR_ME = "\u{10F000}"; // the signs the page works with, see SIGNS
{
  const T = team(); let n = 0;
  const say = (mid, body, x = {}) => { T.messages.push({ id: mid, channel_id: "ch1", workspace_id: WS, sender_kind: "human", sender_user_id: ANN, sender_agent_id: null, type: "text", hop: 0, reply_to_id: null, attachments: [], meta: {}, created_at: iso(600 - ++n), ...noted(T, body), ...x }); };
  const byBot = { sender_kind: "agent", sender_agent_id: "a1", sender_user_id: null };
  const LEFT = id(99);
  say("plain", `早 ${at(BO)} 看`);
  say("hand", "早 @小明 看");
  say("you", `${at(ME)} 和 ${at(BO)}`);
  say("gone", "", { body: "找 @Old Name 問", mentioned_people: [{ id: LEFT, at: 2, len: 9 }] });
  say("emoji", `😀👩‍🚀 ${at(BO)} 😀${at(ZED)}好`);
  say("marks", `**重要 ${at(BO)}** 和 \`x ${at(ZED)}\` 和 https://example.com/a${at(BO)}`);
  say("block", "```js\nhi " + at(BO) + "\n```");
  say("table", `| 誰 | 做 |\n| --- | --- |\n| ${at(BO)} | 寫 |\n| ${at(ME)} | 看 |`);
  say("list", `# ${at(BO)} 的事\n- 一 ${at(ME)}\n- 二`);
  say("bot-name", `${at(ORCA)} 和 @orca`);
  say("all-name", `${at(ALL)} 早`);
  say("quoted", `**問** ${at(BO)} 和 ${at(ME)}\n第二行 ${at(ZED)}`);
  say("answer", "好", { reply_to_id: "quoted" });
  say("odd-only", `a${FAR}b${FAR_ME}c`);
  say("odd", `${FAR}${FAR_ME}${at(BO)} ${FAR}\u{10FFFD} ${at(ME)}`);
  const bad = { "past the end": { at: 1, len: 999 }, "after the end": { at: 50, len: 2 }, "no place": {}, "no length": { at: 1 }, "words": { at: "x", len: "y" } };
  Object.entries(bad).forEach(([what, p], i) => say(`bad${i}`, "", { body: "abc 好", mentioned_people: [{ id: BO, ...p }] }));
  say("bad-null", "", { body: "abc 好", mentioned_people: null });
  say("bad-beside", "", { body: "a @小明 b", mentioned_people: [{ id: BO, at: 90, len: 3 }, { id: BO, at: 2, len: 3 }] });
  // Long enough to be folded: what doesn't matter goes.
  const line = (i) => `第${i}段。${"這裡是一段平常的說明，沒有什麼特別的地方。".repeat(4)}`;
  say("long", [...Array(4)].map((_, i) => line(i)).concat(`${at(ME)} 麻煩看這段。`, line(5), `${at(BO)} 這段是給另一個人的。`, line(7), line(8), line(9)).join("\n\n"), byBot);

  const P = await open(T), text = (mid) => P.msg(mid).querySelector(".text"), marks = (mid, inIt = "") => [...text(mid).querySelectorAll(`${inIt} .at-person`)].map((x) => x.textContent).join();
  check("the name is marked where it stands", text("plain").textContent === "早 @小明 看" && marks("plain") === "@小明", text("plain").innerHTML);
  check("the same words written by hand are not", text("hand").textContent === "早 @小明 看" && !marks("hand"), text("hand").innerHTML);
  check("you are called you, in words and not by a colour alone", text("you").textContent === "@你 和 @小明" && text("you").querySelector(".at-me")?.textContent === "@你" && text("you").querySelectorAll(".at-me").length === 1, text("you").innerHTML);
  check("who has left keeps the name that was written", text("gone").textContent === "找 @Old Name 問" && marks("gone") === "@Old Name", text("gone").innerHTML);
  check("after emoji the places still fit", text("emoji").textContent === "😀👩‍🚀 @小明 😀@😀 Zed＠home好" && marks("emoji") === "@小明,@😀 Zed＠home", text("emoji").innerHTML);
  check("in bold and in code", marks("marks", "b") === "@小明" && marks("marks", "code") === "@😀 Zed＠home", text("marks").innerHTML);
  check("an address ends where a name begins", text("marks").querySelector("a").getAttribute("href") === "https://example.com/a" && text("marks").textContent.endsWith("https://example.com/a@小明"), text("marks").innerHTML);
  check("in a block of code", marks("block", "pre") === "@小明", text("block").innerHTML);
  check("in a table", marks("table", "td") === "@小明,@你" && text("table").querySelectorAll("tr").length === 3, text("table").innerHTML);
  check("in a heading and a list", marks("list") === "@小明,@你" && text("list").textContent.includes("二"), text("list").innerHTML);
  check("a person called as a bot is, is a person, and the bot beside them a bot", marks("bot-name") === "@orca" && text("bot-name").textContent === "@orca 和 @orca" && text("bot-name").querySelectorAll(".at-bot").length === 1, text("bot-name").innerHTML);
  check("nor is someone called all everyone", marks("all-name") === "@all" && !text("all-name").querySelector(".at-bot"), text("all-name").innerHTML);

  const strange = (s) => /[\u{F0000}-\u{10FFFF}]/u.test(s), quote = () => P.msg("answer").querySelector(".quote");
  check("a quote has the names in one line, without a sign of ours", quote().querySelector(".quote-gist").textContent === "問 @小明 和 @你 第二行 @😀 Zed＠home" && !strange(quote().textContent), quote().textContent);
  quote().querySelector(".quote-fold").click();
  check("opened too", quote().querySelector(".quote-all").textContent === "問 @小明 和 @你\n第二行 @😀 Zed＠home", quote().textContent);
  P.msg("quoted").querySelector(".reply-btn").click();
  check("and so has the line over the box", P.$("reply-to").textContent.includes("@小明 和 @你") && !strange(P.$("reply-to").textContent), P.$("reply-to").textContent);
  check("signs that somebody wrote are no names", !marks("odd-only") && text("odd-only").textContent === `a${FAR}b${FAR_ME}c`, text("odd-only").innerHTML);
  check("nor beside real ones", marks("odd") === "@小明,@你" && text("odd").textContent === "\uFFFD\uFFFD@小明 \uFFFD\uFFFD @你", text("odd").innerHTML);
  for (const [i, what] of Object.keys(bad).entries()) check(`a place that can't be (${what}): the text as it is`, text(`bad${i}`)?.textContent === "abc 好" && !marks(`bad${i}`), text(`bad${i}`)?.innerHTML);
  check("none noted at all", text("bad-null")?.textContent === "abc 好", text("bad-null")?.innerHTML);
  check("a good place beside a bad one counts", text("bad-beside").textContent === "a @小明 b" && marks("bad-beside") === "@小明", text("bad-beside").innerHTML);
  check("in a long answer that is folded, what calls you shows", !!text("long").querySelector(".gap") && marks("long") === "@你" && !text("long").textContent.includes("另一個人"), text("long").textContent);
  text("long").querySelector(".fold-btn").click();
  check("unfolded, everyone does", marks("long") === "@你,@小明" && !strange(text("long").textContent), marks("long"));

  T.workspace_members.find((p) => p.user_id === BO).display_name = "大明"; T.workspace_members = T.workspace_members.filter((p) => p.user_id !== ZED); await P.refresh();
  check("someone has another name now: every message shows that one", text("plain").textContent === "早 @大明 看" && marks("table", "td") === "@大明,@你" && marks("block", "pre") === "@大明" && marks("long") === "@你,@大明", text("plain").textContent);
  check("what was written by hand stays", text("hand").textContent === "早 @小明 看");
  check("quotes as well, and who left since keeps theirs", quote().textContent.includes("@大明") && quote().textContent.includes("@😀 Zed＠home") && marks("emoji") === "@大明,@😀 Zed＠home", quote().textContent);

  const E = await open(T, { lang: "en" });
  check("in English", E.msg("you").querySelector(".at-me").textContent === "@You", E.msg("you").textContent);
  E.type(""); E.pick("@ann", ANN); check("the note as well", E.note() === "This notifies Ann Lee.", E.note());
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
