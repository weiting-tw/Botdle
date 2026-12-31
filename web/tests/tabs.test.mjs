// Two tabs of one browser, each in a workspace of its own: what each keeps when it is loaded again, left and come
// back to. web/app.js with a mocked Supabase.
//   cd web/tests && npm install jsdom@25 && node tabs.test.mjs
// localStorage is one for all tabs, sessionStorage is the tab's. A page is a new JSDOM each time. One that goes hears
// "pagehide"; from then on no answer reaches it, but what it had sent goes on at the server.
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import path from "path";
import { signsOut } from "./signs-out.mjs";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const read = (f) => fs.readFileSync(dir + f, "utf8");
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
// Up to 6 seconds: a send without an answer is only said to have failed after 3 (MAY_GO in app.js).
const until = async (ok) => { for (let i = 0; i < 200; i++) { if (ok()) return true; await wait(30); } return false; };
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
const GENERAL = id(1), PLANS = id(2), LOCKED = id(3), CLUB = id(4), TALK = id(5), HOME = id(6);
const LAST = "botdle.workspace.u-ann", DRAFTS = "botdle.drafts";
// Ann has two workspaces; Ben has his own, and is in Ann's first.
function world() {
  const now = new Date(Date.now() - 60000).toISOString();
  const said = (ws, ch, body) => ({ id: `x-${ch}`, workspace_id: ws, channel_id: ch, sender_kind: "human", sender_user_id: "u-ann", type: "text", body, created_at: now, hop: 0, attachments: [] });
  const channel = (i, ws, name, more = {}) => ({ id: i, workspace_id: ws, name, hop_limit: 10, ...more });
  return {
    workspaces: [["wa", "Ann's lab", "u-ann", 1], ["wc", "The club", "u-ann", 2], ["wb", "Ben's place", "u-ben", 3]].map(([i, name, owner_id, n]) => ({ id: i, name, owner_id, created_at: new Date(n * 1e9).toISOString() })),
    workspace_members: [["wa", "u-ann", "owner"], ["wc", "u-ann", "owner"], ["wb", "u-ben", "owner"], ["wa", "u-ben", "admin"]].map(([workspace_id, user_id, role]) => ({ workspace_id, user_id, role, display_name: null })),
    channels: [channel(GENERAL, "wa", "general"), channel(PLANS, "wa", "plans"), channel(LOCKED, "wa", "vault", { e2e: true }), channel(CLUB, "wc", "general"), channel(TALK, "wc", "talk"), channel(HOME, "wb", "general")],
    messages: [said("wa", GENERAL, "in general"), said("wa", PLANS, "in plans"), said("wc", CLUB, "in the club"), said("wc", TALK, "in talk"), said("wb", HOME, "at bens")],
    channel_members: [], agents: [], connectors: [], message_state_log: [], delivery_events: [], task_assignments: [], message_reactions: [], approvals: [], channel_briefs: [],
  };
}
// What Row Level Security leaves of a table for someone.
function seen(B, me, t) {
  const into = (ws) => B.workspace_members.some((m) => m.workspace_id === ws && m.user_id === me);
  return B[t].filter((r) => into(t === "workspaces" ? r.id : r.workspace_id));
}
const never = new Promise(() => {});
// Its keys are its own properties, as in a browser.
const storage = (kept = {}) => Object.assign(Object.create({ getItem(k) { return Object.hasOwn(this, k) ? this[k] : null; }, setItem(k, v) { this[k] = String(v); }, removeItem(k) { delete this[k]; } }), kept);
const blocked = new Proxy({}, { get() { throw new Error("storage is blocked"); }, ownKeys() { throw new Error("storage is blocked"); } });
const browser = (B, kept = {}) => ({ B, inserts: [], local: storage({ "botdle.lang": "en", "botdle.guide.u-ann": "off", "botdle.guide.u-ben": "off", ...kept }) });

function tab(W, { session = ANN, at = "", stored = {}, closed = false } = {}) {
  const { B } = W, T = { pages: 0, session, own: closed ? blocked : storage(stored), local: closed ? blocked : W.local, reads: [], hub: {} };
  T.open = (address) => {
    T.pages++; T.reads.length = 0;
    const w = new JSDOM(html, { url: address, pretendToBeVisual: true }).window, d = w.document, P = { w, gone: false };
    w.HTMLDialogElement.prototype.showModal = w.HTMLDialogElement.prototype.show = function () { this.open = true; };
    w.HTMLDialogElement.prototype.close = function () { if (this.open) { this.open = false; setTimeout(() => this.dispatchEvent(new w.Event("close"))); } };
    w.Element.prototype.scrollIntoView = () => {};
    const location = { get href() { return w.location.href; }, get hash() { return w.location.hash; }, get search() { return w.location.search; }, get pathname() { return w.location.pathname; }, get origin() { return w.location.origin; },
      reload() { setTimeout(() => { if (T.P === P) T.reload(); }); } };
    const heard = (p) => p.then((x) => P.gone ? never : x, (e) => { if (P.gone) return never; throw e; }); // a page that is gone hears nothing
    const from = (t) => {
      const tests = []; let columns = "", row = null;
      const run = async () => {
        const me = T.session?.user.id;
        if (row) {
          W.inserts.push(row);
          const { before, store = true, answer } = W.next?.shift() ?? {};
          await before;
          const twice = B[t].some((m) => m.idempotency_key && m.idempotency_key === row.idempotency_key);
          if (store && !twice && row.workspace_id !== B.channels.find((c) => c.id === row.channel_id)?.workspace_id) return { data: null, error: { code: "23503", message: "the channel is of another workspace" } };
          if (store && !twice) B[t].push({ id: `real-${B[t].length}`, type: "text", hop: 0, reply_to_id: null, attachments: [], created_at: new Date().toISOString(), ...row });
          const error = await answer;
          return { data: null, error: error ?? (twice ? { code: "23505", message: "duplicate key" } : null) };
        }
        await T.slow;
        if (T.down) return { data: null, error: { message: "Failed to fetch" } };
        const rows = structuredClone(seen(B, me, t).filter((r) => tests.every((f) => f(r))));
        if (t === "workspaces" || t === "workspace_members") T.reads.push(rows.map((r) => t === "workspaces" ? r.id : r.workspace_id).join());
        if (columns.includes("channels(*)")) for (const r of rows) { // what is in a workspace comes along with it
          const x = t === "workspaces" ? r : r.workspace = structuredClone(B.workspaces.find((y) => y.id === r.workspace_id));
          Object.assign(x, { channels: seen(B, me, "channels").filter((c) => c.workspace_id === x.id), agents: [], people: seen(B, me, "workspace_members").filter((m) => m.workspace_id === x.id) });
        }
        return { data: rows, error: null };
      };
      const q = { then: (ok, no) => heard(Promise.resolve().then(run)).then(ok, no) };
      q.select = (c) => { columns = c; return q; };
      for (const m of ["order", "limit", "gte", "is", "lte", "gt"]) q[m] = () => q;
      q.insert = (x) => { row = x; return q; };
      q.eq = (k, v) => { tests.push((r) => !(k in r) || r[k] === v); return q; };
      q.in = (k, v) => { tests.push((r) => v.includes(r[k])); return q; };
      return q;
    };
    let tell;
    const list = () => { const me = T.session?.user.id, all = seen(B, me, "workspaces").map((w) => ({ id: w.id, name: w.name, mine: w.owner_id === me, news: false })); return { max_owned: 5, owned: all.filter((w) => w.mine).length, workspaces: all }; };
    const createClient = () => ({ from, removeChannel() {}, storage: { from: () => ({ uploadToSignedUrl: async () => ({ error: null }) }) }, rpc: async (fn) => fn === "task_list" ? { data: null, error: { code: "PGRST202" } } : ({ data: fn === "my_workspaces" ? list() : [], error: null }),
      channel: () => { const c = { on: () => c, subscribe: () => c }; return c; }, realtime: { setAuth: async () => {} },
      auth: { initialize: async () => ({ error: null }), onAuthStateChange: (f) => { tell = f; setTimeout(() => f("INITIAL_SESSION", T.session)); }, ...signsOut(async () => (T.auth("SIGNED_OUT", null), { error: null })) } });
    const fetch = async (address, { body } = {}) => {
      const p = String(address).replace(/^\/api/, ""), me = T.session?.user.id, b = body ? JSON.parse(body) : {};
      const usual = { "/owner/bootstrap": () => ({ workspace: seen(B, me, "workspaces")[0] }), "/owner/attachments": () => ({ path: "p", token: "t", attachment: { name: b.name, mime: b.mime, size: b.size, path: `up/${b.name}` } }) };
      const got = await heard((async () => await (T.hub[p] ?? usual[p])?.(b) ?? {})());
      return { ok: true, status: 200, headers: new Headers(), json: async () => structuredClone(got), text: async () => "" };
    };
    const g = { document: d, window: w, location, history: w.history, localStorage: T.local, sessionStorage: T.own, Node: w.Node, navigator: { languages: ["en"], platform: "" },
      URL: Object.assign(class extends URL {}, { createObjectURL: () => "blob:x", revokeObjectURL() {} }), fetch, createClient, setInterval: () => 0, console: { ...console, error() {}, warn() {} } };
    Object.assign(T, { P, w, d, $: (n) => d.getElementById(n), auth: (event, s) => { T.session = s; tell(event, s); } });
    new Function(...Object.keys(g), `"use strict"; ${app}`)(...Object.values(g));
  };
  const event = (name, persisted) => Object.assign(new T.w.Event(name), { persisted });
  T.leave = (persisted = false) => { T.w.dispatchEvent(event("pagehide", persisted)); if (!persisted) T.P.gone = true; return T.P; };
  T.reload = (to = T.w.location.href) => { T.leave(); T.open(to); };
  T.back = (P) => { const { w } = P; Object.assign(T, { P, w, d: w.document, $: (n) => w.document.getElementById(n) }); w.dispatchEvent(Object.assign(new w.Event("pageshow"), { persisted: true })); };
  T.copy = () => tab(W, { session: T.session, at: T.w.location.search + T.hash(), stored: { ...T.own } }); // "duplicate tab"
  T.at = (text) => until(() => !T.$("app").hidden && T.$("messages").textContent.includes(text));
  T.in = () => T.$("ws-name").textContent;
  T.hash = () => T.w.location.hash;
  T.box = () => T.$("body").value;
  T.type = (v) => { T.$("body").value = v; T.$("body").dispatchEvent(new T.w.Event("input", { bubbles: true })); };
  T.send = async (v) => { T.type(v); T.$("composer").dispatchEvent(new T.w.Event("submit", { cancelable: true })); await wait(); };
  T.file = (name) => { Object.defineProperty(T.$("attach-input"), "files", { configurable: true, value: [new T.w.File(["abc"], name, { type: "text/plain" })] }); T.$("attach-input").dispatchEvent(new T.w.Event("change")); };
  T.pick = (c) => T.d.querySelector(`#channels [data-id="${c}"] button`).click();
  T.link = (c) => { T.w.location.hash = to(c); };
  T.press = (text) => [...T.d.querySelectorAll("button")].find((x) => x.textContent.trim() === text).click();
  T.rows = (text) => [...T.d.querySelectorAll("#messages .msg")].filter((n) => n.textContent.includes(text));
  T.says = () => T.$("toast").hidden ? "" : T.$("toast").textContent;
  T.info = () => `${T.in()} | ${T.hash()} | ${T.$("messages").textContent.slice(0, 120)} | box "${T.box()}" | ${T.says()} | ${JSON.stringify({ ...(closed ? {} : T.own) })}`;
  T.open("http://localhost:3000/" + at);
  return T;
}
const to = (c) => `#c=${c}`, BARE = "http://localhost:3000/";
const held = () => { let go; const until = new Promise((r) => { go = r; }); return { until, go }; };
const arrived = (W, text) => W.B.messages.filter((m) => m.body === text), sent = (W, text) => W.inserts.filter((m) => m.body === text);
// Tab one in Ann's lab, tab two in the club, opened later.
async function two(W = browser(world())) {
  const one = tab(W, { at: to(GENERAL) }); await one.at("in general");
  const other = tab(W, { at: to(CLUB) }); await other.at("in the club");
  return [W, one, other];
}

// ---- each tab stays in its workspace ----
{
  const [W, one, other] = await two();
  check("two tabs, two workspaces; a new tab gets the one opened last", one.in() === "Ann's lab" && other.in() === "The club" && W.local[LAST] === "wc", W.local[LAST]);
  one.reload(BARE);
  check("loaded again without a channel in the address: the first tab stays in its workspace", await one.at("in general") && one.in() === "Ann's lab", one.info());
  check("and no other one was read on the way", !one.reads.some((r) => r.includes("wc")), one.reads.join(" | "));
  other.reload(BARE);
  check("and so does the second", await other.at("in the club") && other.in() === "The club", other.info());
  one.reload(BARE + to(PLANS)); await one.at("in plans");
  check("with a channel in the address nothing of the other workspace is read first either", !one.reads.some((r) => r.includes("wc")), one.reads.join(" | "));
  const third = tab(W); await until(() => !third.$("app").hidden);
  check("a new tab opens the one that was opened last", third.in() === "Ann's lab", third.info());
}
{ // nothing was ever kept: the usual one opens, and that is what this tab stays in
  const W = browser(world()), one = tab(W); await one.at("in general");
  const other = tab(W, { at: to(CLUB) }); await other.at("in the club"); one.reload(BARE);
  check("a tab that opened the usual workspace by itself stays in it as well", await one.at("in general") && one.in() === "Ann's lab", one.info());
}
{
  const W = browser(world(), { [LAST]: "wc" }), one = tab(W, { closed: true });
  check("storage is blocked: their usual workspace opens", await one.at("in general"), one.info());
  one.reload(BARE); check("again as well", await one.at("in general"), one.info());
}
// ---- when the tab must not go back there ----
{
  const [W, one, other] = await two();
  W.B.workspace_members = W.B.workspace_members.filter((m) => !(m.workspace_id === "wc" && m.user_id === "u-ann"));
  other.w.dispatchEvent(new other.w.Event("focus"));
  check("removed from the workspace: the tab opens the usual one, and says why", await until(() => other.pages === 2) && await other.at("in general") && /The club/.test(other.says()) && other.own[LAST] === "wa", other.info());
  one.reload(BARE); await one.at("in general");
  check("the other tab isn't touched by it", one.in() === "Ann's lab");
}
{
  const [W, one, other] = await two(); one.type("ann's words"); one.pick(PLANS); await one.at("in plans"); one.type("more of ann");
  other.auth("SIGNED_OUT", null); await until(() => other.pages === 2 && !other.$("login").hidden);
  check("signed out: the tab keeps no workspace", !Object.keys(other.own).some((k) => k.startsWith("botdle.workspace")), JSON.stringify(other.own));
  one.auth("SIGNED_OUT", null); await until(() => one.pages === 2 && !one.$("login").hidden); await wait();
  check("nor a word that was typed, also not from the page that went", !JSON.stringify([one.own, W.local]).includes("ann's words") && !one.own[DRAFTS], JSON.stringify(one.own));
  one.reload(); await wait(); check("nor when that one goes", !one.own[DRAFTS]);
  one.auth("SIGNED_IN", BEN); await until(() => !one.$("app").hidden); await wait(); one.link(GENERAL); await one.at("in general");
  check("the next person finds nothing in the box, in a channel both may read", one.box() === "", one.info());
}
{
  const W = browser(world()), T = tab(W, { session: BEN, stored: { [LAST]: "wa", [DRAFTS]: JSON.stringify({ user: "u-ann", at: Date.now(), texts: [[GENERAL, "ann's words"]], out: [{ key: "k", me: "u-ann", workspace_id: "wa", channel_id: GENERAL, body: "ann's message", files: [], uploaded: [], state: "sending", at: new Date().toISOString() }] }) } });
  await until(() => !T.$("app").hidden); T.link(GENERAL); const there = await T.at("in general"); await wait(200);
  check("what somebody else left in this tab is not shown, not sent, and gone", there && T.box() === "" && !W.inserts.length && !T.rows("ann's message").length && !T.own[DRAFTS] && !T.own[LAST], T.info());
}

// ---- drafts ----
{
  const [W, one, other] = await two();
  one.type("for the lab"); one.pick(PLANS); await one.at("in plans"); one.type("for plans\n  second line");
  check("while the page is open, nothing typed is in a storage", !JSON.stringify([one.own, W.local]).includes("for "), JSON.stringify(one.own));
  one.reload();
  check("loaded again: what was typed is in its channel, to the letter", await one.at("in plans") && one.box() === "for plans\n  second line", one.info());
  check("once, and out of the storage again", !one.own[DRAFTS]);
  one.reload(); await one.at("in plans"); check("also the second time", one.box() === "for plans\n  second line", one.info());
  one.pick(GENERAL); await one.at("in general");
  check("and so is that of the other channel", one.box() === "for the lab", one.info());
  check("the other tab has none of it", other.box() === "");
  one.link(TALK);
  check("the same tab goes to the other workspace: the box is empty there", await one.at("in talk") && one.in() === "The club" && one.box() === "", one.info());
  one.type("for the club"); one.reload();
  check("loaded again there: its own draft, and not that of the first", await one.at("in talk") && one.box() === "for the club", one.info());
  await one.send("sent in the club");
  check("what is sent there goes there", await until(() => arrived(W, "sent in the club").length === 1) && arrived(W, "sent in the club")[0].channel_id === TALK && !W.inserts.some((m) => /for (the lab|plans)/.test(m.body)), JSON.stringify(W.inserts));
  one.link(GENERAL);
  check("back in the first: its draft is still there", await one.at("in general") && one.box() === "for the lab", one.info());
}
{ // on their own press the installed app keeps the box itself
  const [, one] = await two(); one.type("half a thought");
  const may = one.d.dispatchEvent(Object.assign(new one.w.Event("botdle:reload", { cancelable: true }), { asked: true }));
  one.reload(BARE);
  check("a new version, on their press: the same workspace and channel, and the text once", may && await one.at("in general") && one.in() === "Ann's lab" && one.box() === "half a thought", one.info());
}
{
  const [, one] = await two(); one.type("a word"); one.pick(LOCKED); await until(() => one.hash() === to(LOCKED)); one.type("under lock"); one.leave();
  check("what is typed in a 🔒 channel is not written down when the page goes, the rest is", !JSON.stringify(one.own).includes("under lock") && one.own[DRAFTS]?.includes("a word"), JSON.stringify(one.own));
}
// Going to another workspace: they are asked first, whichever way they go, and what they typed in the 🔒 channel is written nowhere.
{
  const asked = (T) => T.$("ask").open, words = (T) => `${T.$("ask-title").textContent} ${T.$("ask-text").textContent} | ${T.$("ask-no").textContent} | ${T.$("ask-yes").textContent}`;
  const menu = (T) => { T.$("ws-name").click(); T.$("ws-menu").querySelector('[data-key="wc"]').click(); };
  for (const [way, go] of [["the menu", menu], ["a link", (T) => T.link(CLUB)]]) for (const open of [true, false]) {
    const [, one] = await two(); one.type("a word"); one.pick(LOCKED); await until(() => one.hash() === to(LOCKED)); one.type("under lock");
    if (!open) { one.pick(GENERAL); await one.at("in general"); }
    const what = `${way}, ${open ? "typed in the 🔒 channel that is open" : "left in another 🔒 channel"}`, there = () => one.in() === "Ann's lab" && one.pages === 1 && one.hash() === to(open ? LOCKED : GENERAL) && one.box() === (open ? "under lock" : "a word");
    await go(one); await until(() => asked(one));
    check(`${what}: it says what will be gone, before anything`, asked(one) && there() && words(one) === "#vault: text not sent It will be gone when you switch. | Stay here | Switch", `${words(one)} ${one.info()}`);
    one.$("ask-no").click(); await wait();
    check(`${what}: "Stay here", and it is all there`, !asked(one) && there(), one.info());
    let kept = ""; const put = one.own; one.w.addEventListener("pagehide", () => { kept = JSON.stringify(put); });
    await go(one); await until(() => asked(one)); one.$("ask-yes").click(); const went = await one.at("in the club") && one.in() === "The club";
    check(`${what}: "Switch" goes, with the word from #general and nothing of the 🔒 channel`, went && kept.includes("a word") && !kept.includes("under lock") && !JSON.stringify([one.own, one.local]).includes("under lock"), `${kept} ${one.info()}`);
    one.link(LOCKED); await until(() => one.in() === "Ann's lab" && one.hash() === to(LOCKED) && !one.$("app").hidden);
    check(`${what}: back there, the box is empty`, one.box() === "", one.info());
  }
  for (const [what, prepare] of [["only a draft in #general", (T) => T.type("a word")], ["only spaces in the 🔒 channel", async (T) => { T.pick(LOCKED); await until(() => T.hash() === to(LOCKED)); T.type("  "); }]]) {
    const [, one] = await two(); await prepare(one); menu(one);
    check(`${what}: it goes at once`, await one.at("in the club") && one.in() === "The club" && !asked(one), one.info());
  }
  const [, one] = await two(); one.pick(LOCKED); await until(() => one.hash() === to(LOCKED)); one.type("under lock");
  const may = one.d.dispatchEvent(Object.assign(new one.w.Event("botdle:reload", { cancelable: true }), { asked: true }));
  check("a new version waits while something is typed in a 🔒 channel, and writes nothing of it", !may && one.box() === "under lock" && !JSON.stringify(one.own).includes("under lock"), JSON.stringify(one.own));
}

// ---- Back to a page the browser kept whole ----
{
  const [W, one] = await two(); one.type("still here");
  const page = one.leave(true), kept = one.own[DRAFTS]; one.back(page);
  check("it left the draft; come back to, it has it once, and the storage doesn't", kept?.includes("still here") && one.box() === "still here" && !one.own[DRAFTS] && one.pages === 1, one.info());
  one.reload(); await one.at("in general"); check("loaded again after that: still once", one.box() === "still here", one.info());
  const old = one.leave(true); one.open(BARE + to(TALK)); await one.at("in talk"); one.type("in between"); one.pick(CLUB); await one.at("in the club");
  one.link(GENERAL); await one.at("in general"); await one.send(one.box()); await until(() => arrived(W, "still here").length === 1); one.leave(); one.back(old);
  await until(() => one.P !== old && !one.$("app").hidden); await one.at("still here");
  check("another page of this tab had the last word meanwhile: what it sent is not in the box again", one.box() === "" && one.in() === "Ann's lab" && arrived(W, "still here").length === 1, one.info());
}

// ---- a message on its way when the page goes ----
{ // Safari ends the request before the page is told that it goes, and on a phone nothing tells it before that
  const [W, one] = await two(), end = held(), lost = { message: "TypeError: Load failed", code: "" }; // what supabase-js makes of no answer
  const failed = (text) => !!one.rows(text)[0]?.querySelector(".out-failed");
  W.next = [{ store: false, answer: end.until }];
  await one.send("cut off"); one.down = true; end.go(lost); await wait(1000);
  check("the request ends, and nothing says yet that the page goes: not said to have failed", one.rows("cut off").length === 1 && !failed("cut off"), one.info());
  one.down = false; one.reload(); await one.at("cut off"); await until(() => arrived(W, "cut off").length);
  check("the next page sends it on, with the same key", arrived(W, "cut off").length === 1 && sent(W, "cut off").length === 2 && new Set(sent(W, "cut off").map((m) => m.idempotency_key)).size === 1, JSON.stringify(sent(W, "cut off")));
  W.next = [{ store: false, answer: lost }];
  await one.send("stayed");
  check("the page stays: after a while it is said", await until(() => failed("stayed")), one.info());
  const no = held(); W.next = [{ store: false, answer: no.until }];
  await one.send("not allowed"); const from = Date.now(); no.go({ code: "42501", message: "row-level security" }); await until(() => failed("not allowed"));
  check("a refusal, which has a code, is said at once", failed("not allowed") && Date.now() - from < 1500, `${Date.now() - from} ms ${one.info()}`);
}
{
  const [W, one, other] = await two(), h = held(); W.next = [{ before: h.until }];
  await one.send("on its way"); one.reload();
  check("loaded again while it is being sent: it is on the page", await one.at("on its way") && one.rows("on its way").length === 1, one.info());
  h.go(); await until(() => sent(W, "on its way").length === 2); await wait(200);
  const keys = new Set(sent(W, "on its way").map((m) => m.idempotency_key));
  check("sent again with the same key, so it is there once, in its channel", keys.size === 1 && arrived(W, "on its way").length === 1 && arrived(W, "on its way")[0].channel_id === GENERAL, JSON.stringify(sent(W, "on its way")));
  check("the other tab sent nothing", !other.rows("on its way").length);
}
{
  const [W, one] = await two(); W.next = [{ store: false, before: never }];
  await one.send("lost on the way"); one.reload(BARE + to(TALK)); await one.at("in talk"); await until(() => arrived(W, "lost on the way").length);
  const [m] = arrived(W, "lost on the way");
  check("the page now shows another workspace: it still goes to its own", m?.workspace_id === "wa" && m.channel_id === GENERAL && !one.rows("lost on the way").length, JSON.stringify(sent(W, "lost on the way")));
}
{
  const [W, one] = await two(); W.next = [{ store: false, before: never }];
  one.d.querySelector(".reply-btn").click(); await one.send("an answer"); one.reload(); await until(() => arrived(W, "an answer").length);
  check("one that answers another still does", arrived(W, "an answer")[0]?.reply_to_id === `x-${GENERAL}`, JSON.stringify(sent(W, "an answer")));
}
{
  const [W, one] = await two(); W.next = [{ store: false, answer: { code: "42501", message: "row-level security" } }];
  await one.send("refused"); await until(() => one.rows("refused")[0]?.classList.contains("failed")); one.reload(); await one.at("refused"); await wait(200);
  check("one that was not sent is still there, and is not sent by itself", one.rows("refused")[0].classList.contains("failed") && sent(W, "refused").length === 1, one.info());
  one.press("Send again"); await until(() => arrived(W, "refused").length);
  check("but on their press, with the same key", arrived(W, "refused").length === 1 && new Set(sent(W, "refused").map((m) => m.idempotency_key)).size === 1);
}
{
  const [W, one] = await two(); W.next = [{ store: false, before: never }];
  await one.send("from yesterday"); one.leave(); const real = Date.now; Date.now = () => real() + 600000; one.open(one.w.location.href);
  await one.at("from yesterday"); await wait(200); Date.now = real;
  check("the tab is opened again much later: it asks first", one.rows("from yesterday")[0].classList.contains("failed") && sent(W, "from yesterday").length === 1, one.info());
}
{
  const [W, one] = await two(); W.next = [{ store: false, before: never }];
  one.file("a.txt"); await one.send("with a file"); await until(() => sent(W, "with a file").length); one.reload(); await until(() => arrived(W, "with a file").length);
  check("its files are up already: it goes with them", arrived(W, "with a file")[0]?.attachments?.[0]?.name === "a.txt", JSON.stringify(sent(W, "with a file")));
}
{
  const [W, one] = await two(); one.hub["/owner/attachments"] = () => never;
  one.file("b.txt"); await one.send("half up"); one.reload(); await one.at("in general");
  check("they were not: it says so, and the text is back in the box", one.box() === "half up" && /files was not sent/.test(one.says()) && !sent(W, "half up").length, one.info());
}
{
  const [W, one] = await two(); W.next = [{ store: false, answer: { message: "Failed to fetch" } }];
  await one.send("second thoughts"); await until(() => one.rows("second thoughts")[0]?.classList.contains("failed"));
  one.slow = never; one.press("Back to the box"); await wait(); const asking = one.rows("second thoughts")[0].classList.contains("sending");
  one.slow = null; one.reload(); await one.at("second thoughts"); await wait(200);
  check("loaded again while it goes back to the box: it is not sent by itself", asking && sent(W, "second thoughts").length === 1 && one.rows("second thoughts")[0]?.classList.contains("failed"), `${asking} ${sent(W, "second thoughts").length} ${one.info()}`);
}
{
  const [W, one] = await two(); W.next = [{ store: false, answer: { message: "Failed to fetch" } }];
  one.file("c.txt"); await one.send(""); await until(() => one.$("messages").querySelector(".failed")); one.reload(); await one.at("in general");
  const shown = () => one.$("messages").querySelector(".msg.failed")?.textContent ?? "";
  check("not sent, only a file, and loaded again: it still says which file", shown().includes("c.txt"), shown());
  one.press("Back to the box"); await until(() => /Pick them again/.test(one.says()));
  check("... back to the box: it says that the file has to be picked again", /Pick them again/.test(one.says()), one.info());
}
for (const locked of [false, true]) {
  const [W, one] = await two(); one.hub["/owner/attachments"] = () => never; one.file("d.txt"); await one.send("still going up");
  const row = () => one.d.querySelector(`#channels [data-id="${GENERAL}"]`)?.innerHTML, open = row();
  if (locked) { W.B.channels.find((c) => c.id === GENERAL).e2e = true; one.w.dispatchEvent(new one.w.Event("online")); } // as if written there: without keys nothing can be sent in one
  const going = !locked || await until(() => row() !== open);
  let code = false; one.hub["/owner/invites/redeem"] = (b) => { if (b.code) code = true; return {}; };
  one.hub["/owner/workspaces/create"] = () => { if (!code) throw new Error("invite_required: enter an invite code"); return { workspace: { id: "wc", name: "The club" } }; };
  const submit = (n) => one.$(n).dispatchEvent(new one.w.Event("submit", { cancelable: true }));
  one.$("ws-name").click(); one.$("ws-menu").querySelector('[data-key="add"]').click(); one.$("ws-new-name").value = "New"; submit("ws-new");
  await until(() => one.$("invite-form")); one.$("invite-code").value = "AAAA"; submit("invite-form");
  if (locked) { await until(() => one.$("ask").open); one.$("ask-yes").click(); }
  await until(() => one.pages === 2); await one.at("in the club"); one.link(GENERAL); await until(() => !one.$("app").hidden && one.in() === "Ann's lab" && one.$("messages").textContent);
  if (locked) check("... but not those of a 🔒 channel, which are written nowhere, and that was said first", going && one.box() === "", one.info());
  else check("a new workspace that took an invite code: the words of a message whose file was still going up are in its box", one.box() === "still going up", one.info());
}
{ // "Duplicate tab" copies the storage of the tab
  const [W, one] = await two(), h = held(); W.next = [{ before: h.until }];
  one.type("mine"); one.pick(PLANS); await one.at("in plans"); await one.send("only once"); one.leave();
  const twin = one.copy(); one.open(one.w.location.href); await one.at("in plans"); await twin.at("in plans"); h.go(); await until(() => sent(W, "only once").length >= 3); await wait(200);
  check("a tab copied at that very moment: both send it, with one key, and it is there once", arrived(W, "only once").length === 1 && new Set(sent(W, "only once").map((m) => m.idempotency_key)).size === 1, JSON.stringify(sent(W, "only once")));
  const copy = one.copy(); await copy.at("in plans"); copy.pick(GENERAL); await copy.at("in general");
  check("a tab copied while the page is open: the same workspace, and no draft twice", copy.in() === "Ann's lab" && copy.box() === "", copy.info());
}
{
  const [W, one] = await two(), h = held(); W.next = [{ before: h.until }, { before: h.until }];
  await one.send("before going"); one.reload(); await one.at("before going"); one.link(TALK); await wait(200);
  check("going to another workspace waits for one that a page before had begun", one.in() === "Ann's lab" && /still being sent/.test(one.says()), one.info());
  h.go(); check("and then goes", await one.at("in talk") && arrived(W, "before going").length === 1, one.info());
}
const settles = async (ok) => { const end = Date.now() + 10000; while (!ok() && Date.now() < end) await wait(30); return ok(); }; // the page may take a few seconds to say that one failed
// Sent after the switch was pressed, while the hub is still being told that this workspace was looked at.
{
  const [W, one] = await two(), SEEN = "https://x.supabase.co/rest/v1/rpc/workspace_seen", log = [], gates = [held(), held()], up = held();
  let said = 0; new one.w.MutationObserver((all) => { for (const { addedNodes } of all) for (const n of addedNodes) if (/still being sent/.test(n.textContent)) said++; }).observe(one.$("toast"), { childList: true });
  one.hub[SEEN] = async () => { const gate = gates[log.filter((x) => x === "seen").length]; log.push("seen"); await gate?.until; return {}; };
  one.hub["/owner/attachments"] = async (b) => { await up.until; log.push("up"); return { path: "p", token: "t", attachment: { name: b.name, path: `up/${b.name}` } }; };
  one.link(TALK); await until(() => log.length);
  one.file("late.txt"); await one.send("sent late"); gates[0].go(); await until(() => said); await wait(100);
  check("sent with a file after the switch was pressed: the page waits for it, and says so", one.pages === 1 && !sent(W, "sent late").length && /still being sent/.test(one.says()), one.info());
  up.go(); await until(() => log.length === 3); const again = log.join();
  const last = held(); W.next = [{ before: last.until }]; await one.send("later still"); gates[1].go(); await wait(300); const stays = one.pages === 1; last.go();
  check("then it goes, asking nothing, and both arrived, the file as well", stays && await one.at("in talk") && !one.$("ask").open && arrived(W, "later still").length === 1 && arrived(W, "sent late")[0]?.attachments?.[0]?.name === "late.txt", `${stays} ${one.info()}`);
  check("the hub is told again after the wait, until nothing was on its way", again === "seen,up,seen" && log.filter((x) => x === "seen").length === 3, `${again} | ${log}`);
  check("that it waits is said once", said === 1, said);
  one.link(GENERAL); check("back again: both are there, and the box is empty", await one.at("sent late") && one.rows("later still").length === 1 && one.box() === "", one.info());
}
{
  const [W, one] = await two(), up = held(); let asked = 0; one.hub["/owner/attachments"] = async () => { asked++; await up.until; throw new Error("no room"); };
  one.link(TALK); one.file("big.txt"); await one.send("too big"); await until(() => asked); up.go(); await settles(() => one.$("ask").open);
  check("one that fails while the page waits, before its file is up: it asks about the file", one.$("ask").open && /files you have not sent/.test(one.$("ask-text").textContent) && one.pages === 1 && !sent(W, "too big").length, one.info());
}
{
  const [W, one] = await two(), h = held(); W.B.workspace_members.push({ workspace_id: "wb", user_id: "u-ann", role: "member", display_name: null }); W.next = [{ before: h.until }];
  await one.send("one at a time"); one.link(TALK); await until(() => /still being sent/.test(one.says())); one.link(HOME); await wait(); h.go();
  check("another one is chosen while it waits: only that one opens", await one.at("at bens") && one.pages === 2, `${one.pages} ${one.info()}`);
}
// No answer came, so it may be there already. It goes from one workspace to the next as it is, with its key, and is no draft.
{
  const lost = { store: false, answer: { message: "Failed to fetch" } }, keys = (W, text) => new Set(sent(W, text).map((m) => m.idempotency_key)).size;
  const failed = (T, text) => T.rows(text)[0]?.classList.contains("failed");
  const begin = async (next, file) => {
    const [W, one] = await two(); W.B.workspace_members.push({ workspace_id: "wb", user_id: "u-ann", role: "member", display_name: null }); W.next = [next];
    if (file) one.file(file);
    one.down = !!next.store; await one.send("the lost one"); await settles(() => failed(one, "the lost one")); one.down = false; // nor can it ask whether it arrived
    return [W, one];
  };
  const kept = (T) => JSON.parse(T.own[DRAFTS] ?? "{}");
  {
    const [W, one] = await begin({ ...lost, store: true }); const was = failed(one, "the lost one") && arrived(W, "the lost one").length === 1;
    one.link(TALK); await one.at("in talk");
    check("it had arrived; in the other workspace nothing shows of it", was && !one.rows("the lost one").length && one.box() === "" && !one.$("ask").open, one.info());
    one.link(GENERAL); await one.at("the lost one"); await wait(200);
    check("... back again it is there once, not as one that was not sent, and the box is empty", one.rows("the lost one").length === 1 && !failed(one, "the lost one") && one.box() === "" && sent(W, "the lost one").length === 1, one.info());
  }
  {
    const [W, one] = await begin(lost); const key = sent(W, "the lost one")[0].idempotency_key, left = []; const own = one.own;
    const go = async (link, text) => { one.w.addEventListener("pagehide", () => left.push(kept({ own }))); one.link(link); await one.at(text); };
    const nowhere = [];
    for (const [link, text] of [[CLUB, "in the club"], [PLANS, "in plans"], [HOME, "at bens"], [TALK, "in talk"]]) {
      await go(link, text); one.reload(); await one.at(text); await wait(100);
      nowhere.push(!one.rows("the lost one").length && one.box() === "" && !one.says());
    }
    check("through three workspaces, each loaded again: it shows nowhere but in its channel, and is not sent by itself", nowhere.every(Boolean) && sent(W, "the lost one").length === 1, `${nowhere} ${one.info()}`);
    check("... each time it is left once, with its key, and not as a draft", left.length === 4 && left.every((x) => x.out?.length === 1 && x.out[0].key === key && x.out[0].state === "failed" && !x.texts.length), JSON.stringify(left));
    await one.send("written there"); await until(() => arrived(W, "written there").length);
    check("... and is not in the way of what is written there", await until(() => one.rows("written there").length === 1 && !one.rows("written there")[0].classList.contains("sending")) && arrived(W, "written there")[0].channel_id === TALK, one.info());
    one.link(GENERAL); await one.at("the lost one");
    check("... back in its channel it says that it was not sent", one.rows("the lost one").length === 1 && failed(one, "the lost one") && one.box() === "", one.info());
    one.press("Send again"); await until(() => arrived(W, "the lost one").length); await until(() => !failed(one, "the lost one"));
    check("... sent again, with the same key: it is there once, in its channel", arrived(W, "the lost one").length === 1 && keys(W, "the lost one") === 1 && arrived(W, "the lost one")[0].channel_id === GENERAL && one.rows("the lost one").length === 1, JSON.stringify(sent(W, "the lost one")));
  }
  {
    const [W, one] = await begin(lost); one.link(TALK); await one.at("in talk"); one.link(GENERAL); await one.at("the lost one");
    W.B.messages.push({ id: "late", type: "text", hop: 0, reply_to_id: null, attachments: [], created_at: new Date().toISOString(), ...sent(W, "the lost one")[0] });
    one.press("Back to the box"); await until(() => /did arrive/.test(one.says()));
    check("back to the box after that, and it had arrived: it says so, and the box stays empty", /did arrive/.test(one.says()) && one.box() === "", one.info());
    check("... and it shows once", await until(() => one.rows("the lost one").length === 1 && !one.rows("the lost one")[0].matches(".failed, .sending")), one.info());
  }
  {
    const [W, one] = await begin(lost); one.link(TALK); await one.at("in talk"); one.link(GENERAL); await one.at("the lost one");
    one.press("Back to the box"); check("... it had not: its text is in the box, and nowhere else", await until(() => one.box() === "the lost one") && !one.rows("the lost one").length && sent(W, "the lost one").length === 1, one.info());
  }
  {
    const [W, one] = await begin(lost, "up.txt"); one.link(TALK);
    check("its file is up already: nothing is lost, so nothing is asked", await one.at("in talk") && one.pages === 2 && !one.$("ask").open, one.info());
    one.link(GENERAL); await one.at("the lost one"); const shows = one.rows("the lost one")[0].textContent.includes("up.txt"); one.press("Send again");
    check("... and it is sent with it", await until(() => arrived(W, "the lost one").length === 1) && shows && arrived(W, "the lost one")[0].attachments?.[0]?.name === "up.txt" && keys(W, "the lost one") === 1, JSON.stringify(sent(W, "the lost one")));
  }
  {
    const [, one] = await begin(lost, "up.txt"); one.file("new.txt"); one.link(TALK); await until(() => one.$("ask").open);
    check("another file is still in the box: it asks", one.$("ask").open && one.pages === 1, one.info());
  }
  {
    const [W, one] = await begin({ store: false, answer: { code: "42501", message: "row-level security" } }); one.link(TALK); await one.at("in talk"); one.link(GENERAL); await one.at("in general");
    check("refused by the server: it surely isn't there, so it is a draft again", one.box() === "the lost one" && !one.rows("the lost one").length && sent(W, "the lost one").length === 1, one.info());
  }
  {
    const [, one] = await begin({ store: false, answer: { code: "42501", message: "row-level security" } }, "no.txt"); one.link(TALK); await until(() => one.$("ask").open);
    check("... with a file, which will be gone: it asks", one.$("ask").open && one.pages === 1, one.info());
  }
  { // the channel was locked after that
    const [W, one] = await begin(lost), own = one.own; W.B.channels.find((c) => c.id === GENERAL).e2e = true;
    const row = () => one.d.querySelector(`#channels [data-id="${GENERAL}"]`)?.innerHTML, open = row(); one.w.dispatchEvent(new one.w.Event("online")); const locked = await until(() => row() !== open);
    let left = null; one.w.addEventListener("pagehide", () => { left = JSON.stringify([own, W.local]); });
    one.link(TALK); await until(() => one.$("ask").open); const words = one.$("ask-title").textContent; one.$("ask-yes").click(); await one.at("in talk");
    check("its channel is a 🔒 one by now: that it will be gone is said first, and it is written nowhere", locked && /#general: text not sent/.test(words) && left !== null && !left.includes("the lost one") && !JSON.stringify([one.own, W.local]).includes("the lost one"), `${words} ${left}`);
  }
}
{
  const [W, one] = await two(); W.next = [{ store: false, before: never }];
  one.type("a draft"); one.pick(PLANS); await one.at("in plans"); await one.send("tried"); one.down = true; one.reload();
  await until(() => /Couldn't load/.test(one.$("loading").textContent)); one.down = false; one.reload();
  check("a page that could not load, and is loaded again: nothing is lost", await one.at("in plans") && await until(() => arrived(W, "tried").length === 1), one.info());
  one.pick(GENERAL); await one.at("in general"); check("nor the draft", one.box() === "a draft", one.info());
}

// ---- links, with another tab open ----
{
  const [W, one, other] = await two(); one.link(TALK);
  check("a link to the other workspace: this tab goes there", await one.at("in talk") && one.in() === "The club", one.info());
  other.reload(BARE); check("the other tab is where it was", await other.at("in the club"), other.info());
  one.link(GENERAL); await one.at("in general"); other.reload(BARE);
  check("also when this one goes back", await other.at("in the club") && other.in() === "The club", other.info());
  one.link(HOME); await until(() => /can't open it/.test(one.says())); one.reload(BARE);
  check("one they may not open: they stay, also after loading again", await one.at("in general") && one.in() === "Ann's lab", one.info());
  const fresh = tab(W, { at: to(HOME) });
  check("the same on a fresh load", await until(() => /can't open it/.test(fresh.says())) && fresh.in() === "Ann's lab", fresh.info());
}

// ---- what else a tab keeps ----
{
  const [W, one, other] = await two();
  const code = (T, c) => { T.own["botdle.connect"] = JSON.stringify({ user: "u-ann", workspace: T === one ? "wa" : "wc", handle: c, code: c, channel_ids: [], expiresAt: new Date(Date.now() + 1e6).toISOString() }); };
  code(one, "bdd_lab"); code(other, "bdd_club"); one.own["botdle.pair"] = "LAB-1"; one.hub["/owner/pair/lookup"] = () => ({ requested_name: "x", capabilities: [] });
  one.reload(BARE); other.reload(BARE); await one.at("in general"); await other.at("in the club"); await wait();
  check("the code for a bot is shown in the tab and workspace it was made in", one.$("connect-cmd").textContent.includes("bdd_lab") && other.$("connect-cmd").textContent.includes("bdd_club"), [one.$("connect-cmd").textContent, other.$("connect-cmd").textContent]);
  check("and a pairing link asks in its tab, in that tab's workspace", one.$("add-sheet").open && one.$("pair-code").value === "LAB-1" && one.in() === "Ann's lab" && !other.$("add-sheet").open, one.info());
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
