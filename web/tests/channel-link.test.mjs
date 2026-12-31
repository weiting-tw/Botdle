// The address of a channel (#c=<its id>): opening one, also in another workspace or
// before signing in, and the address that follows the open channel. web/app.js with a mocked Supabase.
//   cd web/tests && npm install jsdom@25 && node channel-link.test.mjs
// As in signout.test.mjs each page is a new JSDOM, and location.reload() opens the
// next one with the storage of the browser and the tab.
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import path from "path";
import { signsOut } from "./signs-out.mjs";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const read = (f) => fs.readFileSync(dir + f, "utf8");
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const until = async (ok) => { for (let i = 0; i < 100; i++) { if (ok()) return true; await wait(30); } return false; };
const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : "  " + info)); };

const words = (f) => `(() => { ${read(`locales/${f}.js`).replace("export default", "return")} })()`;
const i18n = read("i18n.js").replace(/^import zhHant.*$/m, () => `const zhHant = ${words("zh-Hant")};`).replace(/^import en .*$/m, () => `const en = ${words("en")};`).replace(/^export /gm, "");
const names = /^import \{([^}]*)\} from "\.\/i18n\.js/m.exec(read("app.js"))[1];
const faces = read("faces.js").replace(/^export /gm, ""), faceNames = /^import \{([^}]*)\} from "\.\/faces\.js/m.exec(read("app.js"))[1];
const app = read("app.js").replace(/^import \{ createClient \}.*$/m, "").replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "/api";')
  .replace(/^import \{[^}]*\} from "\.\/i18n\.js.*$/m, () => `const {${names}} = (() => { ${i18n}; return {${names}}; })();`)
  .replace(/^import \{[^}]*\} from "\.\/faces\.js.*$/m, () => `const {${faceNames}} = (() => { ${faces}; return {${faceNames}}; })();`).replace(/import\("\.\/home\.js[^)]*\)/, "Promise.resolve(null)")
  .replaceAll("import.meta.url", '"https://x.example/app.js"'); // it runs as a plain script here
const html = read("index.html").replace(/<script[^>]*><\/script>/g, "");
process.on("unhandledRejection", () => {}); // a page that was left may fail as it likes

const login = (who) => ({ access_token: who, user: { id: `u-${who}`, email: `${who}@example.com` } });
const ANN = login("ann"), BEN = login("ben");
const id = (n) => `00000000-0000-4000-8000-00000000000${n}`;
const GENERAL = id(1), PLANS = id(2), OLD = id(3), CLUB = id(4), TALK = id(5), HOME = id(6), NOWHERE = id(9), NEW = id("a");
// Ann has a workspace and is in the club as well; Ben has only his own.
function world() {
  const now = new Date().toISOString();
  const said = (ws, ch, body, attachments = []) => ({ id: `x-${ch}`, workspace_id: ws, channel_id: ch, sender_kind: "human", sender_user_id: "u-ann", type: "text", body, created_at: now, hop: 0, attachments });
  const channel = (i, ws, name, more = {}) => ({ id: i, workspace_id: ws, name, hop_limit: 10, ...more });
  return {
    workspaces: [{ id: "wa", name: "Ann's lab", owner_id: "u-ann" }, { id: "wc", name: "The club", owner_id: "u-cat" }, { id: "wb", name: "Ben's place", owner_id: "u-ben" }],
    workspace_members: [["wa", "u-ann", "owner"], ["wc", "u-ann", "admin"], ["wb", "u-ben", "owner"]].map(([workspace_id, user_id, role]) => ({ workspace_id, user_id, role, display_name: null })),
    channels: [channel(GENERAL, "wa", "general"), channel(PLANS, "wa", "plans"), channel(OLD, "wa", "old", { archived_at: now }), channel(CLUB, "wc", "general"), channel(TALK, "wc", "talk"), channel(HOME, "wb", "general")],
    messages: [said("wa", GENERAL, "in general", [{ path: "wa/note.txt", name: "note.txt", mime: "text/plain", size: 4 }]), said("wa", PLANS, "in plans"), said("wa", OLD, "in old"), said("wc", CLUB, "in the club"), said("wc", TALK, "in talk"), said("wb", HOME, "at bens")],
    channel_members: [], agents: [], connectors: [], message_state_log: [], delivery_events: [], task_assignments: [], message_reactions: [], approvals: [], channel_briefs: [],
  };
}
// What Row Level Security leaves of a table for someone.
function seen(B, me, t) {
  const into = (ws) => B.workspace_members.some((m) => m.workspace_id === ws && m.user_id === me);
  return B[t].filter((r) => into(t === "workspaces" ? r.id : r.workspace_id));
}

function tab(B, { session = null, at = "", local = {}, stored = {} } = {}) {
  const T = { pages: 0, session, hub: {}, asked: [], rpc: {} };
  T.open = (address, kept, tabOnly) => {
    T.pages++;
    const w = new JSDOM(html, { url: address, pretendToBeVisual: true }).window, d = w.document;
    for (const [k, v] of kept) w.localStorage.setItem(k, v);
    for (const [k, v] of tabOnly) w.sessionStorage.setItem(k, v);
    w.HTMLDialogElement.prototype.showModal = w.HTMLDialogElement.prototype.show = function () { this.open = true; };
    w.HTMLDialogElement.prototype.close = function () { if (this.open) { this.open = false; setTimeout(() => this.dispatchEvent(new w.Event("close"))); } };
    w.Element.prototype.scrollIntoView = () => {};
    const location = { get href() { return w.location.href; }, get hash() { return w.location.hash; }, get search() { return w.location.search; }, get pathname() { return w.location.pathname; }, get origin() { return w.location.origin; },
      reload() { setTimeout(() => { if (T.w === w) T.open(w.location.href, Object.entries(w.localStorage), Object.entries(w.sessionStorage)); }, 20); } };
    const from = (t) => {
      const tests = []; let columns = "";
      const q = { then: (ok, no) => Promise.resolve().then(async () => {
        const looks = t === "channels" && columns === "id,workspace_id";
        if (looks) { T.asked.push(tests.length); await T.slow; }
        if (looks && T.down) return { data: null, error: { message: "down" } };
        const me = T.session?.user.id, rows = structuredClone(seen(B, me, t).filter((r) => tests.every((f) => f(r))));
        if (columns.includes("channels(*)")) for (const r of rows) { // what is in a workspace comes along with it
          const w = t === "workspaces" ? r : r.workspace = structuredClone(B.workspaces.find((x) => x.id === r.workspace_id));
          Object.assign(w, { channels: seen(B, me, "channels").filter((c) => c.workspace_id === w.id), agents: [], people: seen(B, me, "workspace_members").filter((m) => m.workspace_id === w.id) });
        }
        return { data: rows, error: null };
      }).then(ok, no) };
      q.select = (c) => { columns = c; return q; };
      for (const m of ["order", "limit", "gte", "lte", "gt", "insert"]) q[m] = () => q;
      q.is = (k, v) => { tests.push((r) => (r[k] ?? null) === v); return q; }; q.not = (k) => { tests.push((r) => (r[k] ?? null) !== null); return q; };
      q.neq = (k, v) => { tests.push((r) => r[k] !== v); return q; };
      q.eq = (k, v) => { tests.push((r) => !(k in r) || r[k] === v); return q; };
      q.in = (k, v) => { tests.push((r) => v.includes(r[k])); return q; };
      return q;
    };
    let tell;
    const createClient = () => ({ from, removeChannel() {}, storage: { from: () => ({}) }, rpc: async (fn) => ({ data: T.rpc[fn]?.() ?? [], error: null }),
      channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
      auth: { initialize: async () => ({ error: null }), onAuthStateChange: (f) => { tell = f; setTimeout(() => f("INITIAL_SESSION", T.session)); }, verifyOtp: async () => (T.auth("SIGNED_IN", ANN), { error: null }), ...signsOut(async () => (T.auth("SIGNED_OUT", null), { error: null })) } });
    const fetch = async (address) => {
      const p = String(address).replace(/^\/api/, ""), me = T.session?.user.id;
      const usual = { "/owner/bootstrap": () => ({ workspace: seen(B, me, "workspaces")[0] }), "/owner/attachments/urls": () => ({ expires_in: 3600, urls: { "wa/note.txt": "https://x.supabase.co/storage/v1/object/sign/attachments/wa/note.txt?token=t" } }) };
      const got = await (T.hub[p] ?? usual[p])?.() ?? {};
      return { ok: true, status: 200, headers: new Headers(), json: async () => structuredClone(got), text: async () => "note", arrayBuffer: async () => new TextEncoder().encode("note").buffer };
    };
    const g = { document: d, window: w, location, history: w.history, localStorage: w.localStorage, sessionStorage: w.sessionStorage, Node: w.Node, AbortController: w.AbortController, navigator: { languages: ["en"], platform: "" },
      fetch, createClient, setInterval: () => 0, console: { ...console, error() {}, warn() {} } };
    Object.assign(T, { w, d, $: (n) => d.getElementById(n), auth: (event, s) => { T.session = s; tell(event, s); } });
    new Function(...Object.keys(g), `"use strict"; ${app}`)(...Object.values(g));
  };
  T.at = (text) => until(() => !T.$("app").hidden && T.$("messages").textContent.includes(text));
  T.hash = () => T.w.location.hash;
  T.type = (v) => { T.$("body").value = v; T.$("body").dispatchEvent(new T.w.Event("input", { bubbles: true })); };
  T.pick = (c) => T.d.querySelector(`#channels [data-id="${c}"] button`).click();
  T.press = (text) => [...T.d.querySelectorAll("button")].find((x) => x.textContent.trim() === text).click();
  T.says = () => T.$("toast").hidden ? "" : T.$("toast").textContent;
  T.kept = () => T.w.localStorage.getItem("botdle.link");
  T.info = () => `${T.w.location.href} | ${T.$("messages").textContent.slice(0, 80)} | ${T.says()} | ${T.kept()}`;
  T.open("http://localhost:3000/" + at, Object.entries({ "botdle.lang": "en", "botdle.guide.u-ann": "off", "botdle.guide.u-ben": "off", ...local }), Object.entries(stored));
  return T;
}
const to = (c) => `#c=${c}`;
const MISSING = /doesn't exist, or you can't open it/;

// ---- the address follows the open channel ----
{
  const T = tab(world(), { session: ANN, at: "?lang=en" });
  check("without a link the usual channel opens", await T.at("in general"), T.info());
  check("and the address says which one, beside what it said already", T.w.location.search === "?lang=en" && T.hash() === to(GENERAL), T.info());
  const steps = T.w.history.length;
  T.pick(PLANS); await T.at("in plans");
  check("another channel: the address goes along, without a step for Back", T.hash() === to(PLANS) && T.w.history.length === steps, T.info());
  T.pick(GENERAL); await T.at("in general");

  // ---- a link in the page that is open ----
  T.type("half a thought");
  T.$("settings-sheet").showModal();
  T.w.location.hash = to(PLANS);
  check("a link opened in the page: that channel opens", await T.at("in plans") && T.hash() === to(PLANS) && T.pages === 1, T.info());
  check("over nothing else", !T.d.querySelector("dialog[open]"));
  check("what was being written is not in its box", T.$("body").value === "");
  T.w.history.back();
  check("Back goes to the channel before the link, with what was written", await T.at("in general") && T.$("body").value === "half a thought" && T.hash() === to(GENERAL), T.info());
  T.type("");
  T.w.location.hash = to(OLD);
  check("an archived channel opens to read", await T.at("in old") && T.hash() === to(OLD) && T.$("composer").hidden, `${T.info()} ${T.$("composer").hidden}`);
  T.w.location.hash = to(NOWHERE);
  check("one that isn't there: it says so, they stay, and so does the address", await until(() => MISSING.test(T.says())) && T.$("messages").textContent.includes("in old") && T.hash() === to(OLD), T.info());
  T.$("toast").hidden = true;
  const asked = T.asked.length;
  for (const no of ["#c=", "#c=plans", `#c=${PLANS}x`, "#c=%27%20or%201=1", "#something"]) { T.w.location.hash = no; await wait(20); }
  check("anything that is no channel's id is ignored", T.$("messages").textContent.includes("in old") && !T.says() && T.asked.length === asked, T.info());
  T.w.location.hash = to(PLANS.toUpperCase());
  check("capitals don't matter", await T.at("in plans"), T.info());
}
{
  const B = world(), T = tab(B, { session: ANN }); await T.at("in general");
  B.channels.push({ id: NEW, workspace_id: "wa", name: "fresh", hop_limit: 10 });
  T.w.location.hash = to(NEW);
  check("a channel this page doesn't know of yet opens", await until(() => T.$("channel-title").textContent.includes("fresh")) && T.hash() === to(NEW) && T.pages === 1, T.info());
  let go; T.slow = new Promise((r) => { go = r; });
  T.w.location.hash = to(NOWHERE); await wait();
  T.pick(PLANS); await T.at("in plans"); go(); await wait();
  check("they open one themselves while a link is looked up: theirs stays", T.$("messages").textContent.includes("in plans") && T.hash() === to(PLANS) && !T.says(), T.info());
  T.down = true; T.w.location.hash = to(NOWHERE);
  check("the hub can't be reached: it says that, not that there is no such channel", await until(() => /Couldn't load/.test(T.says())) && T.hash() === to(PLANS), T.info());
}

// ---- opening the page with a link ----
{
  const T = tab(world(), { session: ANN, at: to(PLANS) });
  check("the page opened with a link: that channel, and the address stays", await T.at("in plans") && T.hash() === to(PLANS) && !T.kept(), T.info());
  check("nothing more was asked for one of this workspace", !T.asked.length, T.asked.length);
}
{
  const T = tab(world(), { session: ANN, at: to(OLD) });
  check("an archived one, too", await T.at("in old") && T.$("composer").hidden, T.info());
}
{
  const T = tab(world(), { session: ANN, at: to(HOME) });
  check("someone else's channel: the usual one opens, and it says why", await T.at("in general") && MISSING.test(T.says()) && T.hash() === to(GENERAL), T.info());
}
{
  const T = tab(world(), { session: ANN, at: "#c=nonsense" });
  check("no channel's id: the usual one opens, without a word", await T.at("in general") && !T.says() && T.hash() === to(GENERAL), T.info());
}
{
  const T = tab(world(), { session: ANN, at: to(PLANS), stored: { "botdle.resume": JSON.stringify({ user: "u-ann", channel: GENERAL, body: "kept words" }) } });
  check("a link counts more than the channel an update left", await T.at("in plans") && T.$("body").value === "", `${T.info()} ${T.$("body").value}`);
  T.pick(GENERAL); await T.at("in general");
  check("whose text is still there", T.$("body").value === "kept words", T.$("body").value);
}
{
  const T = tab(world(), { session: ANN, at: to(NOWHERE) });
  T.down = true;
  await until(() => /Couldn't load/.test(T.$("loading").textContent)); T.down = false;
  const hash = T.hash(); T.w.history.replaceState(null, "", to(TALK)); T.w.dispatchEvent(new T.w.Event("hashchange"));
  T.press("Try again");
  check("the page couldn't load: the link waits, a newer one takes its place", hash === to(NOWHERE) && await T.at("in talk"), `${hash} ${T.info()}`);
}

// ---- another workspace ----
{
  const T = tab(world(), { session: ANN, at: to(TALK), local: { "botdle.workspace.u-ann": "wa" } });
  check("a channel of another workspace they are in: that one opens, at the channel", await T.at("in talk") && T.$("ws-name").textContent === "The club" && T.hash() === to(TALK) && T.pages === 1, T.info());
  check("and is the one they come back to", T.w.localStorage.getItem("botdle.workspace.u-ann") === "wc");
}
{
  const T = tab(world(), { session: ANN, local: { "botdle.workspace.u-ann": "wa" } }); await T.at("in general");
  T.type("for later");
  T.w.location.hash = to(TALK);
  check("the same in the page that is open", await T.at("in talk") && T.$("ws-name").textContent === "The club" && T.hash() === to(TALK) && T.pages === 2, T.info());
  T.w.location.hash = to(GENERAL);
  check("and back, with what was being written there", await T.at("in general") && T.$("body").value === "for later" && T.hash() === to(GENERAL), `${T.info()} ${T.$("body").value}`);
}
{ // A thread there, by a link to it and by a notification, which names only the channel.
  const B = world(), root = id("b"), talk = B.messages.find((m) => m.channel_id === TALK), at = (n) => new Date(Date.now() + n * 1000).toISOString();
  B.messages.push({ ...talk, id: root, body: "a question", created_at: at(1) }, { ...talk, id: id("c"), body: "its answer", created_at: at(2), thread_root_id: root, sender_user_id: "u-cat" });
  for (const [what, hash] of [["a link to a thread of another workspace", `${to(TALK)}&t=${root}`], ["a notification from a channel there, for an answer in a thread", `${to(TALK)}&told`]]) {
    const T = tab(B, { session: ANN, local: { "botdle.workspace.u-ann": "wa" } }); await T.at("in general");
    T.rpc.channel_threads = () => [{ root_id: root, replies: 1, last_at: at(2), people: [], seen_at: null, unread: 1 }];
    T.w.location.hash = hash; await T.at("in talk");
    check(`${what}: that thread is open once the page is there`, await until(() => T.$("thread").textContent.includes("its answer")) && T.pages === 2 && T.hash() === `${to(TALK)}&t=${root}`, T.info());
  }
}

// ---- not signed in ----
{
  const T = tab(world(), { at: to(PLANS) }); await wait();
  check("signed out: the sign-in page, and the link is out of the address but kept", !T.$("login").hidden && T.hash() === "" && T.kept()?.includes(PLANS), T.info());
  const left = JSON.parse(T.kept()).until - Date.now();
  check("for an hour", left > 3500000 && left <= 3600000, left);
  // The button in the mail opens another tab.
  const mail = tab(world(), { at: "?mail=en#token_hash=abc", local: { "botdle.link": T.kept() } }); await wait();
  mail.$("login-link").dispatchEvent(new mail.w.Event("submit", { cancelable: true }));
  check("signed in with the button in the mail, in another tab: the channel opens", await mail.at("in plans") && mail.hash() === to(PLANS), mail.info());
  check("the link is used up", mail.kept() === null, mail.kept());
  T.w.localStorage.removeItem("botdle.link"); // the same storage
  T.auth("SIGNED_IN", ANN);
  check("and with the code, where it was opened", await T.at("in plans") && T.kept() === null, T.info());
}
{
  const T = tab(world()); await wait();
  T.w.location.hash = to(TALK); await wait();
  check("a link opened while the sign-in page is there is kept as well", T.hash() === "" && T.kept()?.includes(TALK), T.info());
  T.auth("SIGNED_IN", ANN);
  check("and opens after it", await T.at("in talk"), T.info());
}
for (const [what, kept] of [["older than an hour", JSON.stringify({ id: PLANS, until: Date.now() - 1 })], ["that makes no sense", "{"], ["with no channel's id", JSON.stringify({ id: "x", until: Date.now() + 60000 })]]) {
  const T = tab(world(), { session: ANN, local: { "botdle.link": kept } });
  check(`a kept link ${what} opens nothing, and is gone`, await T.at("in general") && T.kept() === null && !T.says(), T.info());
}
{
  const T = tab(world(), { at: to(PLANS) }); await wait();
  T.auth("SIGNED_IN", BEN);
  check("someone who may not read it signs in: their own page", await T.at("at bens") && MISSING.test(T.says()) && T.hash() === to(HOME) && T.kept() === null, T.info());
}

// ---- signing out ----
for (const [how, go] of [["signing out", (T) => T.$("signout").click()], ["the session runs out", (T) => T.auth("SIGNED_OUT", null)]]) {
  const T = tab(world(), { session: ANN, at: to(PLANS) }); await T.at("in plans");
  go(T); await until(() => T.pages === 2); await wait();
  check(`${how}: the channel is out of the address, and nothing is kept`, !T.$("login").hidden && T.hash() === "" && T.kept() === null, T.info());
  T.auth("SIGNED_IN", BEN);
  check(`${how}: the next person finds their own page, without a word about it`, await T.at("at bens") && !T.says() && T.hash() === to(HOME), T.info());
}

for (const [who, session, text, at] of [["the next person", BEN, "at bens", HOME], ["the same one", ANN, "in plans", PLANS]]) {
  const B = world(); B.workspace_members.push({ workspace_id: "wa", user_id: "u-ben", role: "member", display_name: null }); // Ben may read it, too
  const T = tab(B, { at: to(PLANS), stored: { "botdle.user": "u-ann" }, local: { "botdle.workspace.u-ben": "wb" } }); await until(() => !T.$("login").hidden); await wait();
  T.auth("SIGNED_IN", session);
  check(`the sign-in had ended before the page was loaded again: ${who} finds ${text}`, await T.at(text) && !T.says() && T.hash() === to(at) && T.kept() === null, T.info());
}
{
  const T = tab(world(), { session: ANN }); await T.at("in general");
  T.w.localStorage.setItem("botdle.link", JSON.stringify({ id: PLANS, until: Date.now() + 60000 }));
  T.$("signout").click(); await until(() => T.pages === 2); await wait();
  check("signing out: a link that was waiting is gone, too", T.kept() === null, T.info());
}
{
  const T = tab(world(), { at: to(PLANS) }); await wait();
  const real = Date.now; T.w.localStorage.removeItem("botdle.link");
  Date.now = () => real() + 3700000;
  T.auth("SIGNED_IN", ANN); const usual = await T.at("in general"); Date.now = real;
  check("the page itself keeps a link for an hour as well", usual && T.hash() === to(GENERAL), T.info());
}

// ---- with an invite ----
for (const yes of [true, false]) {
  const B = world(), T = tab(B, { at: to(PLANS) }); await wait();
  T.hub["/owner/workspace-invites/look"] = () => ({ status: "ok", role: "member", workspace: { id: "wb", name: "Ben's place" }, invited_by: "Ben", channels: ["general"] });
  T.hub["/owner/workspace-invites/accept"] = () => { B.workspace_members.push({ workspace_id: "wb", user_id: "u-ann", role: "member", display_name: null }); return { status: "ok", workspace_id: "wb" }; };
  T.w.location.hash = "invite=tok"; await wait();
  T.auth("SIGNED_IN", ANN); await until(() => T.$("join"));
  if (yes) T.$("join").querySelector("form button.primary").click(); else [...T.$("join").querySelectorAll("form .row button")][0].click();
  if (yes) check("an invite they accept counts more than a link", await T.at("at bens") && T.hash() === to(HOME), T.info());
  else check("one they don't: the link opens", await T.at("in plans") && T.hash() === to(PLANS), T.info());
}

// ---- a file that is open has a step of its own in the history ----
{
  const T = tab(world(), { session: ANN }); await T.at("in general");
  const steps = T.w.history.length, card = () => T.d.querySelector("[data-file]");
  await until(card); card().click(); await wait();
  check("a file is open, one step further, at the same channel", T.$("viewer").open && T.w.history.state?.viewer && T.w.history.length === steps + 1 && T.hash() === to(GENERAL), T.info());
  T.pick(PLANS); await T.at("in plans"); await wait(200);
  check("another channel closes it and takes the step out: that channel stays, and so does its address", !T.$("viewer").open && !T.w.history.state?.viewer && T.$("messages").textContent.includes("in plans") && T.hash() === to(PLANS), T.info());
  T.pick(GENERAL); await T.at("in general"); await until(card); card().click(); await wait();
  T.w.history.back(); await wait(200);
  check("Back closes the file and stays in the channel", !T.$("viewer").open && T.$("messages").textContent.includes("in general") && T.hash() === to(GENERAL), T.info());
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
