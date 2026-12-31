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
// passkeys.js as it is; what the device and the passkey give is stood in for.
const passkeys = `const passkeyFile = ((createClient, askDevice) => { const {${names}} = (() => { ${i18n}; return {${names}}; })(); ${read("passkeys.js").replace(/^import .*$/gm, "").replace(/^export /gm, "")}; return { offered, openLogin, takeHeld }; })(null, async () => ({ held: null, challengeId: "ch", payload: {} }));`;
const app = read("app.js").replace(/^import \{ createClient \}.*$/m, "").replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "/api";')
  .replace(/^import \{[^}]*\} from "\.\/i18n\.js.*$/m, () => `const {${names}} = (() => { ${i18n}; return {${names}}; })();`)
  .replace(/^import \{[^}]*\} from "\.\/faces\.js.*$/m, () => `const {${faceNames}} = (() => { ${faces}; return {${faceNames}}; })();`).replace(/import\("\.\/home\.js[^)]*\)/, "Promise.resolve(null)")
  .replace('import("./passkeys.js")', "Promise.resolve(passkeyFile)")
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
  const said = (ws, ch, body, attachments = []) => ({ id: `x-${ch}`, workspace_id: ws, channel_id: ch, thread_root_id: null, sender_kind: "human", sender_user_id: "u-ann", type: "text", body, created_at: now, hop: 0, attachments });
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
  const T = { pages: 0, session, hub: {}, asked: [], rpc: {}, values: [], left: [] };
  T.open = (address, kept, tabOnly) => {
    T.pages++;
    const w = new JSDOM(html, { url: address, pretendToBeVisual: true }).window, d = w.document;
    for (const [k, v] of kept) w.localStorage.setItem(k, v);
    for (const [k, v] of tabOnly) w.sessionStorage.setItem(k, v);
    w.HTMLDialogElement.prototype.showModal = w.HTMLDialogElement.prototype.show = function () { this.open = true; };
    w.HTMLDialogElement.prototype.close = function () { if (this.open) { this.open = false; setTimeout(() => this.dispatchEvent(new w.Event("close"))); } };
    w.Element.prototype.scrollIntoView = () => {};
    const location = { get href() { return w.location.href; }, get hash() { return w.location.hash; }, get search() { return w.location.search; }, get pathname() { return w.location.pathname; }, get origin() { return w.location.origin; },
      set href(v) { T.left.push(v); }, set hash(v) { w.location.hash = v; }, assign: (v) => T.left.push(v), replace: (v) => T.left.push(v),
      reload() { setTimeout(() => { if (T.w === w) T.open(w.location.href, Object.entries(w.localStorage), Object.entries(w.sessionStorage)); }, 20); } };
    const from = (t) => {
      const tests = [], by = {}; let columns = "";
      const q = { then: (ok, no) => Promise.resolve().then(async () => {
        const looks = t === "channels" && columns === "id,workspace_id";
        if (looks) { T.asked.push(tests.length); await T.slow; }
        if (looks && T.down || T.fail?.(t, by)) return { data: null, error: { message: "down" } };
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
      q.eq = (k, v) => { by[k] = v; T.values.push(v); tests.push((r) => !(k in r) || r[k] === v); return q; };
      q.in = (k, v) => { T.values.push(...v); tests.push((r) => v.includes(r[k])); return q; };
      return q;
    };
    let tell;
    const createClient = () => ({ from, removeChannel() {}, storage: { from: () => ({}) }, rpc: async (fn, args) => { T.values.push(...Object.values(args ?? {}).flat()); return { data: T.rpc[fn]?.() ?? [], error: null }; },
      channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
      auth: { initialize: async () => ({ error: null }), onAuthStateChange: (f) => { tell = f; setTimeout(() => f("INITIAL_SESSION", T.session)); }, verifyOtp: async () => (T.auth("SIGNED_IN", ANN), { error: null }), passkey: { verifyAuthentication: async () => (T.auth("SIGNED_IN", ANN), { error: null }) }, ...signsOut(async () => (T.auth("SIGNED_OUT", null), { error: null })) } });
    const fetch = async (address) => {
      const p = String(address).replace(/^\/api/, ""), me = T.session?.user.id;
      const usual = { "/owner/bootstrap": () => ({ workspace: seen(B, me, "workspaces")[0] }), "/owner/attachments/urls": () => ({ expires_in: 3600, urls: { "wa/note.txt": "https://x.supabase.co/storage/v1/object/sign/attachments/wa/note.txt?token=t" } }) };
      const got = await (T.hub[p] ?? usual[p])?.() ?? {};
      return { ok: true, status: 200, headers: new Headers(), json: async () => structuredClone(got), text: async () => "note", arrayBuffer: async () => new TextEncoder().encode("note").buffer };
    };
    const g = { document: d, window: w, location, history: w.history, localStorage: w.localStorage, sessionStorage: w.sessionStorage, Node: w.Node, AbortController: w.AbortController, navigator: { languages: ["en"], platform: "" },
      fetch, createClient, setInterval: () => 0, console: { ...console, error() {}, warn() {} } };
    Object.assign(T, { w, d, $: (n) => d.getElementById(n), auth: (event, s) => { T.session = s; tell(event, s); } });
    T.navigator = g.navigator; w.open = (v) => T.left.push(v);
    new Function(...Object.keys(g), `"use strict"; ${passkeys} ${app}`)(...Object.values(g));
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
const MISSING = /doesn't exist, or you can't open it/, CUT = /link is incomplete/;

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
  T.w.location.hash = "#something"; await wait(20);
  check("anything that names no channel is ignored", T.$("messages").textContent.includes("in old") && !T.says() && T.asked.length === asked, T.info());
  for (const no of ["#c=", "#c=plans", `#c=${PLANS}x`, `#c=${PLANS.slice(0, 20)}`, "#c=%27%20or%201=1"]) {
    T.$("toast").hidden = true; T.w.location.hash = no; await until(() => T.says());
    check(`no whole id of a channel (${no}): it says so, asks nothing, they stay, and so does the address`, CUT.test(T.says()) && T.$("messages").textContent.includes("in old") && T.asked.length === asked && T.hash() === to(OLD), T.info());
  }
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
  check("no channel's id: the usual one opens, and it says that the link is not whole", await T.at("in general") && await until(() => CUT.test(T.says())) && T.hash() === to(GENERAL), T.info());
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

// ---- the link to a thread ----
const ROOT = id("b"), ANSWER = id("c"), PLAN = id("d"), ASKED = id("e"), SEALED = id(7);
function threaded() {
  const B = world(), one = (ch, i, body, root = null) => ({ ...B.messages.find((m) => m.channel_id === ch), id: i, body, thread_root_id: root });
  B.messages.push(one(GENERAL, ROOT, "a question"), one(GENERAL, ANSWER, "its answer", ROOT), one(PLANS, PLAN, "a plan question"), one(TALK, ASKED, "asked in talk"));
  B.channels.push({ id: SEALED, workspace_id: "wa", name: "sealed", hop_limit: 10, e2e: true });
  B.messages.push({ ...B.messages[0], id: id(8), channel_id: SEALED, body: "a secret" });
  return B;
}
const at = (c, t) => `${to(c)}&t=${t}`;
const inThread = (T) => T.$("thread").hidden ? "" : T.$("thread").textContent;
const opened = (T, text) => until(() => inThread(T).includes(text));
const NO_CHANNEL = "This channel doesn't exist, or you can't open it.", NO_THREAD = "This thread doesn't exist, or you can't open it.";
const menuOf = (T, m) => { T.d.querySelector(`#messages [data-id="${m}"] .more-btn`).click(); return [...T.$("msg-menu").querySelectorAll("button")]; };
const clipboard = (T, writeText) => { Object.defineProperty(T.w, "isSecureContext", { configurable: true, value: true }); T.navigator.clipboard = writeText && { writeText }; T.d.execCommand = () => false; };

{
  const T = tab(threaded(), { session: ANN, at: "app/?lang=en" + to(GENERAL) }); await T.at("a question");
  const wrote = []; clipboard(T, async (x) => { wrote.push(x); });
  const link = `http://localhost:3000/app/${at(GENERAL, ROOT)}`;
  T.w.history.replaceState(null, "", `?lang=en${to(GENERAL)}&told`);
  menuOf(T, ROOT).find((b) => b.textContent === "Copy link").click(); await wait();
  check("a message without replies: its menu copies the link to its thread, with no query and no &told", wrote.length === 1 && wrote[0] === link && /copied/i.test(T.says()) && !T.$("ask").open, `${wrote} ${T.says()}`);
  menuOf(T, ROOT).find((b) => b.textContent === "Open a thread").click(); await opened(T, "a question");
  T.$("toast").hidden = true; T.$("thread-copy").click(); await wait();
  check("and so does the button above the thread", wrote.length === 2 && wrote[1] === link && /copied/i.test(T.says()), `${wrote} ${T.says()}`);

  for (const [how, write] of [["there is no clipboard", null], ["the clipboard refuses", async () => { throw new Error("denied"); }]]) {
    clipboard(T, write); T.$("thread-copy").click(); await wait();
    const box = T.$("ask").querySelector("input");
    check(`${how}: the link is shown, read-only and marked`, T.$("ask").open && box?.value === link && box.readOnly && box.selectionStart === 0 && box.selectionEnd === link.length, `${T.$("ask").open} ${box?.value} ${box?.selectionStart}-${box?.selectionEnd}`);
    const got = []; clipboard(T, async (x) => { got.push(x); });
    T.$("ask-yes").click(); await wait();
    check(`${how}: Try again that works copies it and closes`, got[0] === link && !T.$("ask").open && /copied/i.test(T.says()), `${got} ${T.$("ask").open} ${T.says()}`);
    clipboard(T, write); T.$("thread-copy").click(); await wait(); T.$("ask-no").click(); await wait();
    check(`${how}: Close closes it, for good`, !T.$("ask").open, T.$("ask").open);
  }
  clipboard(T, null); T.$("thread-copy").click(); await wait(); T.$("ask-yes").click(); await wait(200);
  check("Try again that fails as well: the link is still shown", T.$("ask").open && T.$("ask").querySelector("input")?.value === link, `${T.$("ask").open} ${T.says()}`);
  T.$("ask-no").click(); await wait();
  clipboard(T, null); T.d.execCommand = () => true; T.$("thread-copy").click(); await wait();
  check("the old way of copying works: nothing is shown", !T.$("ask").open && /copied/i.test(T.says()), T.says());
}
{
  const T = tab(threaded(), { session: ANN, at: to(SEALED) }); await until(() => !T.$("app").hidden && T.d.querySelector(`#messages [data-id="${id(8)}"] .more-btn`));
  const items = menuOf(T, id(8)).map((b) => b.textContent);
  check("a 🔒 channel: no link in the menu, and no thread with a button above it", items.length && !items.includes("Copy link") && T.$("thread").hidden, items);
}

// Signing in, with the link to a thread.
{
  const T = tab(threaded(), { at: at(PLANS, PLAN) }); await wait();
  check("signed out: the thread is kept with the channel", T.hash() === "" && JSON.parse(T.kept()).thread === PLAN, T.kept());
  const mail = tab(threaded(), { at: "?mail=en#token_hash=abc", local: { "botdle.link": T.kept() } }); await wait();
  mail.$("login-link").dispatchEvent(new mail.w.Event("submit", { cancelable: true }));
  check("the button in the mail, in another tab: the thread opens", await opened(mail, "a plan question") && mail.hash() === at(PLANS, PLAN), mail.info());
  T.w.localStorage.removeItem("botdle.link"); T.auth("SIGNED_IN", ANN);
  check("the code: the thread opens", await opened(T, "a plan question") && T.hash() === at(PLANS, PLAN), T.info());
}
{
  const T = tab(threaded()); await wait();
  T.w.location.hash = at(TALK, ASKED); await wait();
  check("a link to a thread, followed on the sign-in page, is kept", T.hash() === "" && JSON.parse(T.kept() ?? "{}").thread === ASKED, T.kept());
  T.auth("SIGNED_IN", ANN);
  check("and after signing in its workspace and thread open", await opened(T, "asked in talk") && T.$("ws-name").textContent === "The club" && T.hash() === at(TALK, ASKED), T.info());
}
{
  globalThis.PublicKeyCredential = class {};
  const T = tab(threaded()); T.hub["https://x.supabase.co/auth/v1/settings"] = () => ({ passkeys_enabled: true });
  T.w.location.hash = at(PLANS, PLAN);
  await until(() => !T.$("login-passkey").hidden);
  T.$("login-passkey").click();
  check("a passkey: the thread opens", await opened(T, "a plan question") && T.hash() === at(PLANS, PLAN), T.info());
  delete globalThis.PublicKeyCredential;
}
{
  const T = tab(threaded(), { session: ANN, at: at(TALK, ASKED), local: { "botdle.workspace.u-ann": "wa" } });
  check("the page opened with a thread of another workspace: there it is", await opened(T, "asked in talk") && T.$("ws-name").textContent === "The club" && T.hash() === at(TALK, ASKED), T.info());
}

// Nothing but a channel and a thread of this site.
const stayed = (T) => T.w.location.origin + T.w.location.pathname === "http://localhost:3000/" && !T.left.length && T.pages === 1 && !T.values.some((v) => /evil|javascript/i.test(String(v)));
for (const bad of ["#c=https://evil.example/", "#c=javascript:alert(1)", "#c=//evil.example", `${to(PLANS)}&t=https://evil.example/`, `${to(PLANS)}&t=javascript:alert(1)`]) {
  const T = tab(threaded(), { session: ANN, at: bad }); await until(() => !T.$("app").hidden && CUT.test(T.says())); await wait();
  const out = tab(threaded(), { at: bad }); await wait(); out.auth("SIGNED_IN", ANN); await until(() => !out.$("app").hidden); await wait();
  check(`${bad}: it stays here and asks about no such id, signed in or not yet`, stayed(T) && stayed(out), `${T.info()} ${T.left} ${out.info()}`);
}
for (const kept of [{ id: "https://evil.example/" }, { id: "javascript:alert(1)", thread: ROOT }, { id: PLANS, url: "https://evil.example/" }, { id: PLANS, thread: "javascript:alert(1)" }]) {
  const T = tab(threaded(), { session: ANN, local: { "botdle.link": JSON.stringify({ ...kept, until: Date.now() + 60000 }) } });
  await until(() => !T.$("app").hidden && T.$("messages").textContent.includes("in ")); await wait();
  check(`a kept link someone changed (${JSON.stringify(kept)}): it stays here`, stayed(T), `${T.info()} ${T.left}`);
}

// What can't be seen.
for (const [what, t] of [["a thread that isn't there", id(9)], ["a thread of another channel", PLAN], ["a reply", ANSWER]]) {
  const T = tab(threaded(), { session: ANN, at: at(GENERAL, t) }); await T.at("in general");
  const closed = () => T.says() === NO_THREAD && T.$("thread").hidden && T.hash() === to(GENERAL) && T.$("messages").textContent.includes("a question");
  check(`${what}, the page opened with it: one sentence, the thread is closed, the channel stays and &t= goes`, await until(closed), T.info());
  T.$("toast").hidden = true; T.w.location.hash = at(GENERAL, t);
  check(`${what}, followed in the open channel: the same`, await until(closed), `${T.$("thread").hidden} ${T.info()}`);
}
for (const c of [NOWHERE, HOME]) {
  const T = tab(threaded(), { session: ANN, at: at(c, ROOT) }); await T.at("in general");
  const first = T.says(); T.$("toast").hidden = true; T.w.location.hash = at(c, ROOT); await until(() => T.says());
  check(`${c === HOME ? "a channel they may not read" : "a channel that isn't there"}, with a thread: the same words for both`, first === NO_CHANNEL && T.says() === NO_CHANNEL && T.$("thread").hidden && !T.hash().includes("&t="), `${first} ${T.info()}`);
}
{
  const B = threaded(), T = tab(B, { session: ANN, at: to(GENERAL) }); await T.at("a question");
  B.messages = B.messages.filter((m) => m.id !== ROOT && m.id !== ANSWER);
  T.w.location.hash = at(GENERAL, ROOT);
  check("deleted while it still shows in the channel: closed, with the same sentence", await until(() => T.says() === NO_THREAD && T.$("thread").hidden && T.hash() === to(GENERAL)), T.info()); // the address follows a moment later, with a step back
}
{
  const B = threaded(), T = tab(B, { session: ANN, at: at(GENERAL, ROOT) }); await opened(T, "its answer");
  const box = () => T.$("thread").querySelector('[data-part="body"]');
  box().value = "words to keep"; box().dispatchEvent(new T.w.Event("input", { bubbles: true }));
  T.$("thread-close").click(); await wait();
  B.messages = B.messages.filter((m) => m.id !== ROOT && m.id !== ANSWER);
  T.w.location.hash = at(GENERAL, ROOT); await wait(200);
  check("words wait in the box of a thread that is gone: it stays open, to copy them out", !T.$("thread").hidden && box().value === "words to keep" && T.says() !== NO_THREAD, T.info());
}
{
  const B = threaded(), T = tab(B, { session: ANN, at: to(GENERAL) }); await T.at("a question");
  B.messages = B.messages.filter((m) => m.id !== ROOT && m.id !== ANSWER);
  menuOf(T, ROOT).find((b) => b.textContent === "Open a thread").click(); await wait(200);
  check("a thread they open themselves, whose message is gone: it stays open and says so", !T.$("thread").hidden && /deleted/.test(inThread(T)) && T.says() !== NO_THREAD, T.info());
  check("with no button for a link that would open nothing", T.$("thread-copy").hidden);
  menuOf(T, `x-${GENERAL}`).find((b) => b.textContent === "Open a thread").click(); await wait(200);
  check("another thread has the button", inThread(T).includes("in general") && !T.$("thread").hidden && !T.$("thread-copy").hidden, inThread(T));
}
{
  const T = tab(threaded(), { session: ANN, at: at(SEALED, id(8)) });
  check("a 🔒 channel with a thread: the channel opens, and it says why there is no thread", await until(() => !T.$("app").hidden && T.says() === NO_THREAD) && T.$("channel-title").textContent.includes("sealed") && T.$("thread").hidden && T.hash() === to(SEALED), T.info());
  T.$("toast").hidden = true; T.w.location.hash = at(SEALED, id(8));
  check("and the same for one followed while that channel is open", await until(() => T.says() === NO_THREAD && T.hash() === to(SEALED)) && T.$("thread").hidden, T.info());
}
// Where the keyboard goes then: it was in the thread, which is no longer there.
for (const [what, c, phone, place] of [["", GENERAL, false, "body"], [" on a phone, where the box would bring up its keyboard", GENERAL, true, "channel-gear"], [" in an archived channel, which has no box", OLD, false, "channel-gear"]]) {
  if (phone) globalThis.matchMedia = (q) => ({ matches: q === "(hover: none)", addEventListener() {} });
  const T = tab(threaded(), { session: ANN, at: to(c) }), on = () => T.d.activeElement?.id; await T.at(c === OLD ? "in old" : "a question");
  let had = 0; T.$("thread").addEventListener("focusin", () => { had++; });
  T.w.location.hash = at(c, id(9));
  check(`a thread that isn't there closes: the keyboard is back in the channel${what}`, await until(() => T.says() === NO_THREAD) && had === 1 && on() === place, `${had} ${on()} ${T.info()}`);
  delete globalThis.matchMedia;
}
{
  const T = tab(threaded(), { session: ANN, at: to(GENERAL) }); await T.at("a question");
  let open = false; T.$("thread").addEventListener("focusin", () => queueMicrotask(() => { open = !T.$("thread").hidden; T.$("menu").focus(); }), { once: true });
  T.w.location.hash = at(GENERAL, id(9));
  check("a thread that isn't there closes: the keyboard stays where they put it meanwhile", await until(() => T.says() === NO_THREAD) && open && T.d.activeElement?.id === "menu", `${open} ${T.d.activeElement?.id} ${T.info()}`);
}

// Not a whole link: said once.
const once = async (T) => { T.$("toast").hidden = true; T.w.location.hash = "#something"; T.pick(GENERAL); await wait(); return !CUT.test(T.says()); };
{
  const T = tab(threaded(), { session: ANN, at: `${to(PLANS)}&t=abc` });
  check("the thread's id is cut, on loading: the channel opens and it says so", await T.at("in plans") && await until(() => CUT.test(T.says())) && T.$("thread").hidden && T.hash() === to(PLANS), T.info());
  check("once", await once(T), T.says());
  T.w.location.hash = `${to(PLANS)}&t=${PLAN.slice(0, 30)}`;
  check("the same in the open page", await T.at("in plans") && CUT.test(T.says()) && T.$("thread").hidden && T.hash() === to(PLANS), T.info());
  check("once there, too", await once(T), T.says());
}
for (const [what, hash, followed] of [["no channel's id", "#c=abc", false], ["a cut thread id", `${to(PLANS)}&t=abc`, false], ["no channel's id, followed there", "#c=abc", true], ["a cut thread id, followed there", `${to(PLANS)}&t=abc`, true]]) {
  const T = tab(threaded(), followed ? {} : { at: hash }); await wait();
  if (followed) { T.w.location.hash = hash; await wait(); }
  const said = CUT.test(T.says()); T.$("toast").hidden = true;
  T.auth("SIGNED_IN", ANN); await T.at(hash.includes(PLANS) ? "in plans" : "in general"); await wait();
  check(`on the sign-in page, ${what}: said there, and not again after signing in`, said && !CUT.test(T.says()) && !T.$("messages").hidden && (!hash.includes(PLANS) || T.hash() === to(PLANS)), `${said} ${T.info()}`);
}
for (const c of [NOWHERE, HOME]) {
  const what = c === HOME ? "a channel they may not read" : "a channel that isn't there", hash = `${to(c)}&t=abc`;
  const heard = (T) => { const all = []; new T.w.MutationObserver(() => { if (T.says() && all.at(-1) !== T.says()) all.push(T.says()); }).observe(T.$("toast"), { childList: true, subtree: true, characterData: true, attributes: true }); return all; };
  const only = (T, all) => all.length > 0 && all.every((x) => CUT.test(x)) && CUT.test(T.says()) && T.hash() === to(GENERAL) && T.$("thread").hidden;
  const T = tab(threaded(), { session: ANN, at: hash }), first = heard(T); await T.at("in general"); await wait(200);
  check(`${what}, and a cut thread id, on loading: only that the link is not whole`, only(T, first), `${first} ${T.info()}`);
  T.$("toast").hidden = true; await wait(); const then = heard(T), asked = T.asked.length;
  T.w.location.hash = hash; await until(() => T.asked.length > asked); await wait(200);
  check(`${what}, and a cut thread id, in the open page: the same`, only(T, then), `${then} ${T.info()}`);
  const out = tab(threaded(), { at: hash }); await wait(); out.$("toast").hidden = true; await wait(); const later = heard(out);
  out.auth("SIGNED_IN", ANN); await out.at("in general"); await wait(200);
  check(`${what}, and a cut thread id, kept while signing in: the same`, only(out, later), `${later} ${out.info()}`);
}
{
  const T = tab(threaded(), { session: ANN, at: `#t=${ROOT}` });
  check("a thread without its channel, on loading: the usual one opens, and it says that the link is not whole", await T.at("in general") && await until(() => CUT.test(T.says())) && T.$("thread").hidden && T.hash() === to(GENERAL), T.info());
  check("once", await once(T), T.says());
  T.w.location.hash = `#t=${ROOT}`; await wait(200);
  check("the same in the open page: they stay, and so does the address", CUT.test(T.says()) && T.$("thread").hidden && T.hash() === to(GENERAL), T.info());
  const out = tab(threaded(), { at: `#t=${ROOT}` }); await wait();
  check("and on the sign-in page", CUT.test(out.says()) && !out.kept(), out.info());
}
{
  const T = tab(threaded(), { session: ANN, at: `${to(NOWHERE)}&t=abc` });
  let go; T.slow = new Promise((r) => { go = r; });
  const loading = await until(() => T.asked.length) && T.$("app").hidden;
  T.w.location.hash = at(GENERAL, ROOT); await wait(); T.slow = null; go();
  check("a whole link comes while one that is not is still loading: that one opens, without a word about the first", await opened(T, "its answer") && loading && !CUT.test(T.says()) && T.hash() === at(GENERAL, ROOT), `${loading} ${T.info()}`);
}

// A read that fails is not "can't be seen".
{
  const T = tab(threaded(), { session: ANN, at: to(GENERAL), local: { "botdle.workspace.u-ann": "wa" } }); await T.at("in general");
  T.down = true; T.w.location.hash = at(TALK, ASKED);
  const again = () => [...T.$("toast").querySelectorAll("button")].find((b) => b.textContent === "Try again");
  check("the channel of a thread can't be looked up: it says that, with Try again", await until(again) && /Couldn't load/.test(T.says()) && !T.says().includes(NO_CHANNEL), T.says());
  T.down = false; again().click();
  check("which opens the thread the link was to", await opened(T, "asked in talk") && T.hash() === at(TALK, ASKED), T.info());
}
{
  const T = tab(threaded(), { session: ANN, at: to(GENERAL) }); await T.at("in general");
  T.down = true; T.w.location.hash = `${to(NOWHERE)}&t=abc`;
  const again = () => [...T.$("toast").querySelectorAll("button")].find((b) => b.textContent === "Try again");
  const asks = await until(again); T.down = false; again()?.click();
  check("the same for a link that is not whole: after Try again it says that", await until(() => T.says() && !again()) && asks && CUT.test(T.says()), `${asks} ${T.says()}`);
}
for (const gone of [false, true]) {
  const B = threaded(), T = tab(B, { session: ANN });
  T.fail = (t, by) => t === "messages" && by.id === ROOT;
  await T.at("in general"); T.w.location.hash = at(GENERAL, ROOT);
  const again = () => T.$("thread").querySelector('[data-part="messages"] button.primary');
  const waits = await until(again) && !T.$("thread").hidden && T.says() !== NO_THREAD && T.hash() === at(GENERAL, ROOT);
  if (gone) B.messages = B.messages.filter((m) => m.id !== ROOT && m.id !== ANSWER);
  T.fail = null; again().click(); await wait(200);
  if (gone) check("the thread can't be read, and is gone by Try again: closed, and it says so", waits && T.$("thread").hidden && T.says() === NO_THREAD && T.hash() === to(GENERAL), `${waits} ${T.info()}`);
  else check("the thread can't be read: the panel offers Try again, and then it shows", waits && inThread(T).includes("its answer") && !again(), `${waits} ${T.info()}`);
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
