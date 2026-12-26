// More than one workspace on the page: coming with an invite link, going from one
// workspace to another, the members and links sheet, what a member doesn't get,
// being removed, and whom a bot listens to. web/app.js with a mocked Supabase.
//   cd web/tests && npm install jsdom@25 && node workspaces.test.mjs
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
const i18n = read("i18n.js").replace(/^import zhHant.*$/m, `const zhHant = ${words("zh-Hant")};`).replace(/^import en .*$/m, `const en = ${words("en")};`).replace(/^export /gm, "");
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
// Ann's workspace with two channels, and Ben's own.
function world({ benIn = null } = {}) {
  const now = new Date().toISOString();
  const said = (id, ws, ch, who, body) => ({ id, workspace_id: ws, channel_id: ch, sender_kind: "human", sender_user_id: `u-${who}`, type: "text", body, created_at: now, hop: 0, attachments: [] });
  const B = {
    workspaces: [{ id: "wa", name: "Ann's lab", owner_id: "u-ann" }, { id: "wb", name: "Ben's place", owner_id: "u-ben" }],
    workspace_members: [{ workspace_id: "wa", user_id: "u-ann", role: "owner", display_name: "Ann" }, { workspace_id: "wb", user_id: "u-ben", role: "owner", display_name: "Ben" }],
    channels: [{ id: "c1", workspace_id: "wa", name: "general", hop_limit: 10 }, { id: "c2", workspace_id: "wa", name: "secret", hop_limit: 10 }, { id: "cb", workspace_id: "wb", name: "home", hop_limit: 10 }],
    channel_members: [{ id: "m1", workspace_id: "wa", channel_id: "c1", kind: "agent", agent_id: "a1", permission: "post" }, { id: "mb", workspace_id: "wb", channel_id: "cb", kind: "agent", agent_id: "ab", permission: "post" }],
    agents: [{ id: "a1", workspace_id: "wa", handle: "helper", display_name: "Helper", created_by: "u-ann", audience: "owner" }, { id: "ab", workspace_id: "wb", handle: "bbot", display_name: "Bbot", created_by: "u-ben", audience: "owner" }],
    messages: [said("x1", "wa", "c1", "ann", "from the lab"), said("x2", "wa", "c2", "ann", "lab secret"), said("x3", "wb", "cb", "ben", "from my place")],
    connectors: [{ id: "k1", workspace_id: "wa", agent_id: "a1", status: "connected", capabilities: [], version: "botdle-py/0.12.0", last_poll_at: now, last_heartbeat_at: now, paired_at: now }],
    message_state_log: [], delivery_events: [], task_assignments: [], message_reactions: [], approvals: [], channel_briefs: [],
  };
  if (benIn) join(B, benIn);
  return B;
}
function join(B, { role = "member", channels = ["c1"] }) {
  B.workspace_members.push({ workspace_id: "wa", user_id: "u-ben", role, display_name: null });
  for (const c of channels) B.channel_members.push({ id: `h-${c}`, workspace_id: "wa", channel_id: c, kind: "human", user_id: "u-ben", permission: "post" });
}
// What Row Level Security leaves of a table for someone.
function seen(B, me, t) {
  const role = (ws) => B.workspace_members.find((m) => m.workspace_id === ws && m.user_id === me)?.role;
  const channel = (id) => { const c = B.channels.find((x) => x.id === id), r = c && role(c.workspace_id); return !!r && (r !== "member" || B.channel_members.some((m) => m.channel_id === id && m.user_id === me)); };
  return B[t].filter((r) => t === "workspaces" ? role(r.id) : t === "channels" ? channel(r.id) : r.channel_id ? channel(r.channel_id) : role(r.workspace_id));
}

function tab(B, { session = null, hash = "", local = {} } = {}) {
  const T = { pages: 0, calls: [], updates: [], subs: [], inserts: [], session, hub: {} };
  T.open = (address, kept, tabOnly) => {
    T.pages++; T.errors = [];
    const w = new JSDOM(html, { url: address, pretendToBeVisual: true }).window, d = w.document;
    for (const [k, v] of kept) w.localStorage.setItem(k, v);
    for (const [k, v] of tabOnly) w.sessionStorage.setItem(k, v);
    w.HTMLDialogElement.prototype.showModal = w.HTMLDialogElement.prototype.show = function () { this.open = true; };
    w.HTMLDialogElement.prototype.close = function () { if (this.open) { this.open = false; setTimeout(() => this.dispatchEvent(new w.Event("close"))); } };
    w.Element.prototype.scrollIntoView = () => {};
    const location = { get href() { return w.location.href; }, get hash() { return w.location.hash; }, get search() { return w.location.search; }, get pathname() { return w.location.pathname; }, get origin() { return w.location.origin; },
      reload() { T.shownAtReload = !d.getElementById("app").hidden; setTimeout(() => { if (T.w === w) T.open(w.location.href, Object.entries(w.localStorage), Object.entries(w.sessionStorage)); }, 20); } };
    const from = (t) => {
      const tests = []; let change = null, columns = "";
      const q = { then: (ok, no) => Promise.resolve().then(() => {
        const rows = seen(B, T.session?.user.id, t).filter((r) => tests.every((f) => f(r)));
        if (change) { T.updates.push([t, change]); for (const r of rows) Object.assign(r, change); return { data: [], error: null }; }
        if (T.refuse === `${t}:${columns}`) return { data: null, error: { message: "refused" } };
        return B.unreadable === t ? { data: null, error: { message: "unreadable" } } : { data: structuredClone(rows), error: null };
      }).then(ok, no) };
      q.select = (c) => { columns = c; return q; };
      for (const m of ["order", "limit", "gte", "lte", "gt"]) q[m] = () => q;
      q.insert = (row) => { T.inserts.push([t, row]); return T.insert?.(t, row) ?? q; };
      q.eq = (k, v) => { tests.push((r) => !(k in r) || r[k] === v); return q; };
      q.in = (k, v) => { tests.push((r) => v.includes(r[k])); return q; };
      q.update = (x) => { change = x; return q; };
      return q;
    };
    let tell;
    const createClient = () => ({ from, removeChannel() {}, storage: { from: () => ({}) },
      channel: () => { const sub = { filters: [], heard: {}, on: (_e, c, f) => { if (c.filter) sub.filters.push(c.filter); if (c.table) sub.heard[c.table] = { filter: c.filter, f }; return sub; }, subscribe: () => sub }; T.subs.push(sub); return sub; },
      rpc: async (fn) => ({ data: fn === "audit_people" ? B.workspace_members.map((m) => ({ user_id: m.user_id, name: m.display_name ?? m.user_id.slice(2), role: m.role })) : [], error: null }),
      auth: { onAuthStateChange: (f) => { tell = f; setTimeout(() => f("INITIAL_SESSION", T.session)); }, signInWithOtp: async () => ({ error: T.otp ?? null }), ...signsOut(async () => (T.auth("SIGNED_OUT", null), { error: null })) } });
    const fetch = async (address, { body } = {}) => {
      const p = String(address).replace(/^\/api/, ""), b = body ? JSON.parse(body) : {}, me = T.session?.user.id;
      T.calls.push([p, b]);
      const usual = {
        "/owner/bootstrap": () => ({ workspace: seen(B, me, "workspaces").toSorted((x, y) => (y.owner_id === me) - (x.owner_id === me))[0] }),
        "/owner/workspace-invites/list": () => ({ invites: B.links ?? [] }),
      };
      const got = await (T.hub[p] ?? usual[p])?.(b) ?? {};
      return got instanceof Error ? { ok: false, status: 409, json: async () => ({ message: got.message }) } : { ok: true, json: async () => structuredClone(got) }; // as over the wire: not the same object as in the tables
    };
    const g = { document: d, window: w, location, history: w.history, localStorage: w.localStorage, sessionStorage: w.sessionStorage, Node: w.Node, navigator: { languages: ["en"], platform: "" },
      fetch, createClient, setInterval: (f) => { T.tick = f; return 0; }, console: { ...console, error: (...x) => T.errors.push(x.map((y) => y?.stack ?? y).join(" ")), warn() {} } };
    Object.assign(T, { w, d, $: (id) => d.getElementById(id), auth: (event, s) => { T.session = s; tell(event, s); } });
    new Function(...Object.keys(g), `"use strict"; ${app}`)(...Object.values(g));
  };
  T.did = (p) => T.calls.filter(([x]) => x === p).map(([, b]) => b);
  T.press = (text, root = T.d) => { const b = [...root.querySelectorAll("button")].find((x) => x.textContent.trim() === text || x.getAttribute("aria-label") === text); if (!b) throw new Error(`no button "${text}" in ${root.textContent.slice(0, 300)}`); b.click(); };
  T.type = (n, v) => { n.value = v; n.dispatchEvent(new T.w.Event("input", { bubbles: true })); };
  T.submit = (n) => n.dispatchEvent(new T.w.Event("submit", { cancelable: true, bubbles: true }));
  T.at = (text) => until(() => !T.$("app").hidden && T.$("messages").textContent.includes(text));
  T.open("http://localhost:3000/" + hash, Object.entries({ "botdle.lang": "en", "botdle.guide.u-ann": "off", "botdle.guide.u-ben": "off", ...local }).filter(([, v]) => v !== null), []);
  return T;
}
const LOOK = "/owner/workspace-invites/look", ACCEPT = "/owner/workspace-invites/accept";
const invited = (B, T, x = {}) => Object.assign(T.hub, {
  [LOOK]: () => ({ status: "ok", role: "member", workspace: { id: "wa", name: "Ann's lab" }, invited_by: "Ann", channels: ["general"], ...x }),
  [ACCEPT]: () => { join(B, { role: x.role ?? "member" }); return { status: "ok", workspace_id: "wa", role: x.role ?? "member" }; } });

// ---- coming with a link ----
{
  const B = world(), T = tab(B, { hash: "#invite=tok-1" }); invited(B, T); await wait();
  check("signed out: the page says that an invite waits, in one sentence", !T.$("login").hidden && !T.$("login-invited").hidden && T.$("login-invited").textContent === "You're invited to a Botdle workspace", T.$("login-invited").textContent);
  check("the token is out of the address at once", !T.w.location.href.includes("tok-1") && !T.w.location.hash, T.w.location.href);
  check("... and nothing was asked yet", !T.calls.some(([p]) => p.startsWith("/owner")));
  const says = () => T.$("login-msg").textContent, speak = async (code) => { const n = T.d.querySelector("[data-lang]"); n.value = code; n.dispatchEvent(new T.w.Event("change")); await wait(); };
  check("invited, before anything is sent: nothing about an account", !says() && !/account/.test(T.$("login-card").textContent), T.$("login-card").textContent);
  T.otp = { message: "Signups not allowed for otp" }; T.type(T.$("email"), "new@example.com"); T.submit(T.$("login-form")); await wait();
  check("invited, without an account: it says so, and whom to ask for one", /no Botdle account/.test(says()) && /Ask the person who invited you to set up your account/.test(says()), says());
  await speak("zh-Hant");
  check("... in the other language too", /還沒有 Botdle 帳號/.test(says()) && /請聯絡邀請你的人，幫你開通帳號/.test(says()), says());
  await speak("en");
  T.otp = { message: "email rate limit exceeded" }; T.submit(T.$("login-form")); await wait();
  check("invited, another error: only that one", /too many|wait|later/i.test(says()) && !/invited you/.test(says()), says());
  // The link in the e-mail opens another tab: only localStorage goes with it.
  const local = Object.fromEntries(Object.entries(T.w.localStorage)), M = tab(B, { session: BEN, local }); invited(B, M);
  await until(() => M.$("join")?.querySelector("form"));
  const text = M.$("loading").textContent;
  check("signed in, in another tab: who invites, where to, which channels, that earlier messages show, and as whom", ["Ann", "Ann's lab", "# general", "earlier messages", "ben@example.com"].every((x) => text.includes(x)), text);
  check("asked before a workspace is made or anything is joined", M.did(LOOK)[0]?.token === "tok-1" && !M.did("/owner/bootstrap").length && !M.did(ACCEPT).length && M.$("app").hidden, JSON.stringify(M.calls));
  M.type(M.$("join-name"), "Benny"); M.submit(M.$("join").querySelector("form"));
  check("joined: that workspace opens", await M.at("from the lab") && M.$("ws-name").textContent === "Ann's lab", M.$("ws-name").textContent);
  check("... with one accept, the name given, and no workspace of their own made", M.did(ACCEPT).length === 1 && M.did("/owner/me/name")[0]?.name === "Benny" && !M.did("/owner/bootstrap").length);
  check("... and the token is kept nowhere", !JSON.stringify([...Object.entries(M.w.localStorage), ...Object.entries(M.w.sessionStorage)]).includes("tok-1"));
  check("... only the channels they were given", M.$("channels").textContent.includes("general") && !M.$("channels").textContent.includes("secret"));
}
{
  const T = tab(world()); await wait();
  T.otp = { message: "Signups not allowed for otp" }; T.type(T.$("email"), "new@example.com"); T.submit(T.$("login-form")); await wait();
  check("no invite, without an account: the words are as they were", T.$("login-invited").hidden && T.$("login-msg").textContent === "Not sent: There is no Botdle account for this email, and sign-up is not open now. Someone has to invite you before you can join. If you were invited, tell the person who invited you", T.$("login-msg").textContent);
}
{
  const B = world(), T = tab(B, { hash: "#invite=tok-2", session: BEN }); invited(B, T);
  await until(() => T.$("join")?.querySelector("form"));
  T.press("Not now", T.$("join"));
  check("not now: their usual workspace opens and nothing is joined", await T.at("from my place") && !T.did(ACCEPT).length && !T.w.localStorage.getItem("botdle.invite"));
}
{
  const B = world(), T = tab(B, { hash: "#invite=tok-3", session: BEN }); invited(B, T, { role: "admin", channels: [] });
  await until(() => T.$("join")?.querySelector("form"));
  check("an admin link says that every channel shows", /every channel/.test(T.$("join").textContent) && /admin/.test(T.$("join").textContent) && !T.$("join").querySelector("ul"));
}
for (const [status, says] of [["invalid", /not found/], ["revoked", /taken back/], ["expired", /has expired/], ["used_up", /already been used/], ["left", /You left/]]) {
  const T = tab(world(), { hash: "#invite=tok-4", session: BEN }); T.hub[LOOK] = () => new Error(`join_${status}: refused`);
  await until(() => T.$("join"));
  const said = T.$("join")?.textContent ?? "";
  T.press("Go on to Botdle");
  check(`a link that is ${status}: says so, and the page goes on`, says.test(said) && await T.at("from my place") && !T.w.localStorage.getItem("botdle.invite"), said);
}
{
  let slow = true;
  const B = world(), T = tab(B, { hash: "#invite=tok-5", session: BEN }); invited(B, T); const look = T.hub[LOOK];
  T.hub[LOOK] = () => slow ? new Error("join_rate_limited: wait") : look();
  await until(() => T.$("join"));
  const said = T.$("join").textContent; slow = false; T.press("Try again");
  check("too many tries: it can be tried again, the link stays", /10 minutes/.test(said) && await until(() => T.$("join")?.querySelector("form")), said);
  T.hub[ACCEPT] = () => new Error("join_used_up: gone"); T.submit(T.$("join").querySelector("form"));
  check("used up between looking and joining: says so", await until(() => /already been used/.test(T.$("join")?.textContent)), T.$("join").textContent);
}
{
  const T = tab(world({ benIn: {} }), { hash: "#invite=tok-6", session: BEN }); T.hub[LOOK] = () => ({ status: "already_member", workspace_id: "wa" });
  check("already a member: that workspace opens and it says so", await T.at("from the lab") && /already in/.test(T.$("toast").textContent) && !T.did(ACCEPT).length, T.$("toast").textContent);
}
{
  const B = world(), T = tab(B, { session: BEN }); invited(B, T); await T.at("from my place");
  T.w.location.hash = "#invite=tok-7";
  check("a link pasted into a page that is open: it is asked there too", await until(() => T.pages === 2 && T.$("join")?.querySelector("form")) && !T.w.location.hash);
}

// ---- from one workspace to another ----
{
  const T = tab(world({ benIn: {} }), { session: BEN }); await T.at("from my place");
  T.type(T.$("body"), "half a thought"); T.$("ws-open").click(); await until(() => T.$("ws-mine"));
  check("the sheet lists both, and which one is open", /Ben's place.*Open now/.test(T.$("ws-mine").textContent) && /Ann's lab/.test(T.$("ws-mine").textContent), T.$("ws-mine").textContent);
  T.press("Switch to “Ann's lab”");
  check("switched: only the other one's content", await T.at("from the lab") && T.pages === 2 && !/my place|Bbot|half a thought/.test(T.d.body.textContent) && !T.$("body").value);
  check("... and nothing of the old one showed while it loaded", T.shownAtReload === false);
  check("a member sees no other workspace's rows live either", T.subs.at(-1).filters.every((f) => /c1|wa/.test(f)), T.subs.at(-1).filters.join());
  T.type(T.$("body"), "for the lab"); T.$("ws-open").click(); await until(() => T.$("ws-mine")); T.press("Switch to “Ben's place”");
  check("back: the draft is where it was written", await T.at("from my place") && T.$("body").value === "half a thought", T.$("body").value);
  T.$("ws-open").click(); await until(() => T.$("ws-mine")); T.press("Switch to “Ann's lab”"); await T.at("from the lab");
  check("... in the other one too", T.$("body").value === "for the lab", T.$("body").value);
  const again = tab(world({ benIn: {} }), { session: BEN, local: Object.fromEntries(Object.entries(T.w.localStorage)) });
  check("opened another day: the workspace they were in last", await again.at("from the lab"));
  const other = tab(world({ benIn: {} }), { session: ANN, local: Object.fromEntries(Object.entries(T.w.localStorage)) });
  check("... which says nothing about the next person", await other.at("from the lab") && other.did("/owner/bootstrap").length === 1);
  check("... and the hub is told the page's language, for a workspace it may make", other.did("/owner/bootstrap")[0].lang === "en", JSON.stringify(other.did("/owner/bootstrap")));
  const zh = tab(world({ benIn: {} }), { session: BEN, local: { "botdle.lang": "zh-Hant" } });
  check("... also in Chinese", await zh.at("from my place") && zh.did("/owner/bootstrap")[0]?.lang === "zh-Hant", JSON.stringify(zh.did("/owner/bootstrap")));
}
{
  const B = world({ benIn: {} }); B.workspaces.pop(); B.workspace_members.splice(1, 1); B.channels.pop();
  const T = tab(B, { session: BEN }); await T.at("from the lab");
  T.hub["/owner/workspaces/own"] = () => { B.workspaces.push({ id: "wn", name: "My Botdle", owner_id: "u-ben" }); B.workspace_members.push({ workspace_id: "wn", user_id: "u-ben", role: "owner" }); B.channels.push({ id: "cn", workspace_id: "wn", name: "general" }); return { workspace: { id: "wn" } }; };
  T.$("ws-open").click(); await until(() => T.$("ws-mine")); T.press("Create a workspace of your own");
  await until(() => T.did("/owner/workspaces/own").length);
  check("... asked for in the page's language", T.did("/owner/workspaces/own")[0]?.lang === "en", JSON.stringify(T.did("/owner/workspaces/own")));
  check("someone with no workspace of their own can make one, and it opens", await until(() => T.pages === 2 && T.$("ws-name").textContent === "My Botdle"), T.$("ws-name").textContent);
}

// ---- what a member gets ----
{
  const B = world({ benIn: {} }), T = tab(B, { session: BEN, local: { "botdle.workspace.u-ben": "wa", "botdle.guide.u-ben": null } }); await T.at("from the lab");
  check("a member isn't offered to connect a bot; the guide is about calling one", await until(() => !T.$("guide").hidden) && T.$("add-open").hidden && !T.$("guide-open").hidden && /Welcome to “Ann's lab”/.test(T.$("guide").textContent) && !/connect/i.test(T.$("guide").textContent), T.$("guide").textContent);
  [...T.$("bots").querySelectorAll("button")][0].click(); await until(() => T.$("bot-body").textContent);
  check("a bot's sheet: no revoking or deleting; it says whom the bot listens to", !T.$("bot-body").querySelector(".manage") && /listens only to Ann/.test(T.$("bot-body").textContent) && !T.$("bot-body").querySelector("input.audience"), T.$("bot-body").textContent);
  T.$("bot-sheet").close(); T.$("channel-gear").click(); await wait();
  check("a channel's settings: nothing to press that the database refuses", !T.$("channel-panel").querySelector(".remove-bot, .add-bot, .stepper"), T.$("channel-panel").textContent);
  T.$("channel-sheet").close(); T.$("ws-open").click(); await until(() => T.$("ws-people"));
  check("the members, but no links and no managing", /Ann/.test(T.$("ws-people").textContent) && !T.$("ws-links") && !T.$("ws-rename") && T.$("ws-people").querySelectorAll("details").length === 1 && !T.did("/owner/workspace-invites/list").length, T.$("ws-people").textContent);
  T.hub["/owner/members/u-ben/remove"] = () => { B.workspace_members = B.workspace_members.filter((m) => !(m.workspace_id === "wa" && m.user_id === "u-ben")); return {}; };
  T.press("Leave this workspace"); await wait(); T.$("ask-yes").click();
  check("leaving: their own opens, and it says what happened", await T.at("from my place") && /no longer in the workspace “Ann's lab”/.test(T.$("toast").textContent), T.$("toast").textContent);
}
{
  const B = world({ benIn: {} }), T = tab(B, { session: BEN, local: { "botdle.workspace.u-ben": "wa" } }); await T.at("from the lab");
  B.workspace_members = B.workspace_members.filter((m) => !(m.workspace_id === "wa" && m.user_id === "u-ben"));
  T.w.dispatchEvent(new T.w.Event("focus"));
  check("removed by someone else: gone from the page at the next read, and it says so", await T.at("from my place") && !/from the lab/.test(T.d.body.textContent) && /no longer in/.test(T.$("toast").textContent), T.$("messages").textContent);
}
{
  const B = world({ benIn: { channels: [] } }), T = tab(B, { session: BEN, local: { "botdle.workspace.u-ben": "wa" } });
  check("in no channel: says so, with no box to write in", await T.at("no channel for you yet") && T.$("composer").hidden, T.$("messages").textContent);
  check("... and doesn't listen to a channel that isn't there", T.subs.every((s) => s.filters.every((f) => !/undefined|null/.test(f))), T.subs.map((s) => s.filters).join());
  B.channel_members.push({ id: "h", workspace_id: "wa", channel_id: "c1", kind: "human", user_id: "u-ben", permission: "post" });
  T.w.dispatchEvent(new T.w.Event("focus"));
  check("... added to one: it shows by itself, and live", await T.at("from the lab") && !T.$("composer").hidden && T.subs.at(-1).filters.includes("channel_id=eq.c1"), T.subs.at(-1).filters.join());
}

// ---- members and links, for who manages them ----
{
  const B = world({ benIn: {} }), T = tab(B, { session: ANN }); await T.at("from the lab");
  B.links = [{ id: "i1", role: "member", max_uses: 1, uses: 1, created_by: "u-ann", expires_at: new Date().toISOString(), status: "used_up", channels: [{ id: "c1", name: "general" }] }];
  T.$("ws-open").click(); await until(() => T.$("link-form"));
  check("someone who gave no name yet is told apart by the start of their e-mail, for an admin", /ben/.test(T.$("ws-people").textContent), T.$("ws-people").textContent);
  check("a used link can't be taken back anymore", /Used up/.test(T.$("ws-links").textContent) && ![...T.$("ws-links").querySelectorAll("button")].some((b) => b.textContent === "Take back"));
  const picks = [...T.$("link-form").querySelectorAll(".picks input")];
  check("a new link: one use, seven days, the open channel", T.$("link-uses").value === "1" && T.$("link-days").value === "7" && picks.filter((i) => i.checked).map((i) => i.value).join() === "c1");
  picks[0].checked = false; T.submit(T.$("link-form")); await wait();
  check("without a channel nothing is made, and it says why", !T.did("/owner/workspace-invites/create").length && /at least one channel/.test(T.$("link-form").textContent));
  picks[1].checked = true;
  T.hub["/owner/workspace-invites/create"] = (b) => { B.links.unshift({ id: "i2", role: b.role, max_uses: b.max_uses, uses: 0, created_by: "u-ann", expires_at: new Date().toISOString(), status: "open", channels: [{ id: "c2", name: "secret" }] }); return { id: "i2", token: "new-tok", ...b }; };
  T.submit(T.$("link-form")); await until(() => T.$("link-url"));
  check("made: the hub gets what was picked", JSON.stringify(T.did("/owner/workspace-invites/create")[0]) === JSON.stringify({ workspace_id: "wa", role: "member", channel_ids: ["c2"], max_uses: 1, valid_days: 7 }), JSON.stringify(T.did("/owner/workspace-invites/create")));
  check("... and the link is shown, with the token after #", T.$("link-url").textContent === "http://localhost:3000/#invite=new-tok", T.$("link-url").textContent);
  T.hub["/owner/workspace-invites/i2/revoke"] = () => { B.links[0].status = "revoked"; return { id: "i2", changed: true }; };
  T.press("Take back", T.$("ws-links")); await until(() => /Taken back/.test(T.$("ws-links").textContent));
  check("taken back: the list says so and the link is gone from the page", /Taken back/.test(T.$("ws-links").textContent) && !T.$("link-url"));

  const ben = () => T.d.querySelector('#ws-people details[data-user="u-ben"]');
  ben().open = true;
  T.hub["/owner/members/u-ben/channels"] = (b) => { B.channel_members = B.channel_members.filter((m) => m.user_id !== "u-ben"); for (const c of b.channel_ids) B.channel_members.push({ id: `h-${c}`, workspace_id: "wa", channel_id: c, kind: "human", user_id: "u-ben" }); return {}; };
  const box = T.$("see-u-ben-c2"); box.focus(); box.checked = true; box.dispatchEvent(new T.w.Event("change")); await until(() => T.did("/owner/members/u-ben/channels").length && T.$("see-u-ben-c2") !== box);
  check("a member's channels: all that are ticked go to the hub, and the row stays open under the keyboard", T.did("/owner/members/u-ben/channels")[0].channel_ids.join() === "c1,c2" && T.$("see-u-ben-c2").checked && ben().open && T.d.activeElement.id === "see-u-ben-c2");
  T.hub["/owner/members/u-ben/role"] = ({ role }) => { B.workspace_members.find((m) => m.user_id === "u-ben" && m.workspace_id === "wa").role = role; return {}; };
  T.press("Make admin", ben()); await wait();
  check("making an admin is asked first", T.$("ask").open && !T.did("/owner/members/u-ben/role").length);
  T.$("ask-yes").click(); await until(() => /Every|every channel/.test(ben().textContent));
  check("... then done", T.did("/owner/members/u-ben/role")[0]?.role === "admin" && /admin/.test(ben().textContent), ben().textContent);
  T.hub["/owner/members/u-ben/remove"] = () => { B.workspace_members = B.workspace_members.filter((m) => !(m.workspace_id === "wa" && m.user_id === "u-ben")); return {}; };
  T.press("Remove from workspace", ben()); await wait(); T.$("ask-yes").click(); await until(() => !ben());
  check("removed: gone from the list", !ben() && T.did("/owner/members/u-ben/remove")[0]?.workspace_id === "wa");
}
{
  const B = world({ benIn: { role: "admin" } }), T = tab(B, { session: BEN, local: { "botdle.workspace.u-ben": "wa" } }); await T.at("from the lab");
  B.workspace_members.push({ workspace_id: "wa", user_id: "u-cat", role: "member", display_name: "Cat" });
  T.$("ws-open").click(); await until(() => T.$("link-form"));
  const text = T.$("ws-people").textContent;
  check("an admin: invites members, not admins; removes members; makes nobody an admin", !T.$("link-role") && /Remove from workspace/.test(text) && !/Make admin/.test(text), text);
}

// ---- the workspace's name: only its owner changes it, and everyone sees it at once ----
const inWa = () => ({ "botdle.workspace.u-ben": "wa" });
const RENAME = "/owner/workspaces/rename";
const renames = (B, T) => { T.hub[RENAME] = ({ workspace_id, name }) => { B.workspaces.find((w) => w.id === workspace_id).name = name; return { workspace_id, name }; }; };
const said = (T, name) => T.subs.at(-1).heard.workspaces?.f({ eventType: "UPDATE", new: { id: "wa", name, owner_id: "u-ann" }, old: {} });
const minuteLater = (T) => { const now = Date.now; Date.now = () => now() + 61000; try { T.tick(); } finally { Date.now = now; } };
const ready = (T) => until(() => T.$("ws-rename") && T.d.activeElement === T.$("ws-rename"));
const allSelected = (n) => !!n && n.selectionStart === 0 && n.selectionEnd === n.value.length;
{
  const B = world({ benIn: {} }), T = tab(B, { session: ANN }); await T.at("from the lab"); renames(B, T);
  const head = () => T.$("ws-name");
  check("owner: the name in the side bar is a button, named by the workspace, that says it renames", head().tagName === "BUTTON" && head().type === "button" && head().textContent === "Ann's lab" && head().title === "Rename workspace" && !head().hasAttribute("aria-label"), head().outerHTML);
  head().click();
  check("... pressed, the sheet opens with the name focused and selected", await ready(T) && T.$("settings-sheet").open && allSelected(T.$("ws-rename")), T.d.activeElement?.outerHTML);
  T.$("settings-sheet").close(); await wait();
  T.$("settings-sheet").close(); await wait(); T.$("ws-open").click(); await until(() => T.$("ws-rename"));
  check("opened the usual way, nothing is focused by itself", T.d.activeElement !== T.$("ws-rename"));
  const inp = () => T.$("ws-rename"), save = () => T.submit(inp().closest("form"));
  T.type(inp(), "   "); save(); await wait();
  check("a blank name is refused where it can be seen, and nothing is asked", !T.did(RENAME).length && !T.updates.length && !!inp().validationMessage && head().textContent === "Ann's lab", inp().validationMessage);
  T.type(inp(), "  The lab  ");
  check("... typing again takes the refusal away", !inp().validationMessage);
  save(); await until(() => head().textContent === "The lab");
  check("saved through the hub with the trimmed name, and not in the table", JSON.stringify(T.did(RENAME)) === JSON.stringify([{ workspace_id: "wa", name: "The lab" }]) && !T.updates.length, JSON.stringify([T.did(RENAME), T.updates]));
  check("... the side bar and the list show it", head().textContent === "The lab" && await until(() => /The lab.*Open now/.test(T.$("ws-mine")?.textContent)) && inp().value === "The lab", head().textContent);
  T.hub[RENAME] = () => new Error("only the owner");
  T.type(inp(), "Mine now"); save();
  check("refused by the hub: it says so and the name stays", await until(() => /Not saved/.test(T.$("toast").textContent)) && head().textContent === "The lab", T.$("toast").textContent);

  // Someone else renames it while this person is typing.
  await until(() => T.$("link-form"));
  const at = inp(); T.type(at, "half a na"); at.focus(); T.type(T.$("link-uses"), "7");
  const uses = T.$("link-uses");
  check("live: the page listens to its own workspace", T.subs.at(-1).heard.workspaces?.filter === "id=eq.wa", T.subs.at(-1).heard.workspaces?.filter);
  B.workspaces[0].name = "Elsewhere"; said(T, "Elsewhere");
  check("renamed by someone else: side bar and list change at once, with no reload", head().textContent === "Elsewhere" && /Elsewhere.*Open now/.test(T.$("ws-mine").textContent) && T.pages === 1, head().textContent);
  check("... and what is half typed and the focus stay", inp() === at && at.value === "half a na" && T.d.activeElement === at && T.$("link-uses") === uses && uses.value === "7", `${at.value} ${T.d.activeElement?.id}`);
  T.hub["/owner/workspace-invites/create"] = () => ({ id: "i2", token: "tok" }); T.submit(T.$("link-form")); await until(() => T.$("link-url"));
  check("... also when the sheet is drawn again", inp().value === "half a na", inp().value);
  T.type(inp(), "Elsewhere"); said(T, "Once more");
  check("a field nobody changed follows", inp().value === "Once more" && head().textContent === "Once more", inp().value);
}
{
  const B = world({ benIn: {} }), T = tab(B, { session: ANN }); await T.at("from the lab"); renames(B, T);
  const inp = () => T.$("ws-rename"), gate = () => { let open; const held = new Promise((ok) => { open = ok; }); return { held, open }; };
  // The names are read at once, the links later; a rename comes in between.
  const links = gate(); T.hub["/owner/workspace-invites/list"] = async () => { await links.held; return { invites: [] }; };
  T.$("ws-open").click(); await until(() => T.did("/owner/workspace-invites/list").length); await wait();
  B.workspaces[0].name = "Newer"; said(T, "Newer");
  links.open(); await until(inp);
  check("renamed while the sheet is still being read: the new name stays, in it too", T.$("ws-name").textContent === "Newer" && inp().value === "Newer" && /Newer.*Open now/.test(T.$("ws-mine").textContent), [T.$("ws-name").textContent, inp().value, T.$("ws-mine").textContent].join(" | "));
  const saving = gate(), save = T.hub[RENAME]; T.hub[RENAME] = async (b) => { await saving.held; return save(b); };
  const old = inp(); T.type(old, "First"); T.submit(old.closest("form")); await until(() => T.did(RENAME).length);
  T.type(old, "First and more"); old.focus(); old.setSelectionRange(2, 4);
  saving.open(); await until(() => inp() !== old && inp());
  check("typed on while it was being saved: the text and the place in it stay", T.$("ws-name").textContent === "First" && inp().value === "First and more" && T.d.activeElement === inp() && inp().selectionStart === 2 && inp().selectionEnd === 4, [T.$("ws-name").textContent, inp().value, inp().selectionStart, inp().selectionEnd].join(" | "));
}
for (const role of ["member", "admin"]) {
  const B = world({ benIn: { role } }), T = tab(B, { session: BEN, local: inWa() }); await T.at("from the lab");
  const head = T.$("ws-name");
  check(`${role}: the name is a button with no word of renaming`, head.tagName === "BUTTON" && head.textContent === "Ann's lab" && !/rename/i.test(head.title + (head.getAttribute("aria-label") ?? "")), head.outerHTML);
  head.click(); await until(() => T.$("ws-people"));
  check(`${role}: pressing the name opens the sheet, with no form to rename`, T.$("settings-sheet").open && !T.$("ws-rename") && !/Workspace name/.test(T.$("ws-body").textContent), T.$("ws-body").textContent);
  B.workspaces[0].name = "Renamed"; said(T, "Renamed");
  check(`${role}: a rename shows live`, T.$("ws-name").textContent === "Renamed" && /Renamed.*Open now/.test(T.$("ws-mine").textContent) && T.pages === 1, T.$("ws-name").textContent);
  B.workspaces[0].name = "Missed"; minuteLater(T);
  check(`${role}: an event that was missed is made up by the read once a minute`, await until(() => T.$("ws-name").textContent === "Missed"), T.$("ws-name").textContent);
  T.refuse = "workspaces:name"; B.workspaces[0].name = "Unread";
  B.channels[0].name = "still-read"; minuteLater(T);
  check(`${role}: a name that can't be read leaves the rest of the page working`, await until(() => T.$("channels").textContent.includes("still-read")) && T.$("ws-name").textContent === "Missed", T.$("ws-name").textContent);
}

{
  const B = world(), T = tab(B, { hash: "?pair=ABCD", session: ANN });
  T.hub["/owner/pair/lookup"] = () => ({ requested_name: "Mine", capabilities: [], expires_at: new Date().toISOString() });
  await until(() => !T.$("pair-review").hidden);
  said(T, "New lab");
  check("a bot waiting to be approved: the form says the new name", /New lab/.test(T.$("pair-info").textContent) && !/Ann's lab/.test(T.$("pair-info").textContent), T.$("pair-info").textContent);
}
// Where a new bot goes: said while it is named, and beside its code.
{
  const B = world(), T = tab(B, { session: ANN }), says = () => T.$("add-place").textContent; await T.at("from the lab");
  T.hub["/owner/connect"] = ({ handle }) => ({ connect_code: "bdd_1", agent: { id: "a9", handle, display_name: handle, workspace_id: "wa" }, expires_at: new Date(Date.now() + 1800000).toISOString() });
  T.$("add-open").click(); T.$("pick-code").click();
  check("a new bot: the form says which workspace it goes to", !T.$("connect-form").hidden && !T.$("add-code").hidden && says() === "This bot will be added to Ann's lab", says());
  T.type(T.$("connect-name"), "Orca"); T.type(T.$("connect-handle"), "orca"); T.submit(T.$("connect-form")); await until(() => !T.$("connect-result").hidden);
  check("... and so does its code, which is for that one", !T.$("connect-result").hidden && !T.$("add-code").hidden && says().endsWith("Ann's lab") && T.did("/owner/connect")[0].workspace_id === "wa", says());
  said(T, "<i>New</i> lab");
  check("... renamed meanwhile: the new name, as text", says() === "This bot will be added to <i>New</i> lab" && !T.$("add-place").querySelector("i"), T.$("add-place").innerHTML);
}

// ---- whom a bot listens to ----
{
  const B = world({ benIn: {} }), T = tab(B, { session: ANN });
  B.message_state_log = [{ id: 1, message_id: "x1", channel_id: "c1", state: "failed", reason_code: "bot_audience", detail: { agent_id: "a1", owner_id: "u-ann" }, at: new Date().toISOString() }];
  await T.at("from the lab");
  check("a bot that wasn't woken: the message says why, and who can help", /listens only to its owner/.test(T.$("messages").textContent), T.$("messages").textContent);
  T.$("bots").querySelector("button").click(); await until(() => T.$("bot-body").querySelector("input.audience"));
  const box = T.$("bot-body").querySelector("input.audience");
  T.hub["/owner/agents/a1/audience"] = ({ audience }) => { B.agents[0].audience = audience; return { audience, failed_events: 2 }; };
  check("off by default", !box.checked);
  box.checked = true; box.dispatchEvent(new T.w.Event("change")); await until(() => /Everyone/.test(T.$("toast").textContent));
  check("its owner opens it to the workspace", T.did("/owner/agents/a1/audience")[0].audience === "members" && /Everyone/.test(T.$("toast").textContent));
  await wait(300);
  const now = T.$("bot-body").querySelector("input.audience"); now.checked = false; now.dispatchEvent(new T.w.Event("change")); await until(() => /only to you/.test(T.$("toast").textContent));
  check("... and closes it: what waited from others is said", T.did("/owner/agents/a1/audience")[1]?.audience === "owner" && /2 messages/.test(T.$("toast").textContent), T.$("toast").textContent);
}
{
  const T = tab(world(), { session: ANN }); await T.at("from the lab"); T.$("bots").querySelector("button").click(); await until(() => T.$("bot-body").textContent);
  check("alone in the workspace: nothing about it", !T.$("bot-body").querySelector(".audience") && !T.$("bot-body").querySelector("input.audience"));
}

// ---- what can go wrong on the way ----
const gone = (B, who) => { B.workspace_members = B.workspace_members.filter((m) => !(m.workspace_id === "wa" && m.user_id === who)); };
const onlyIn = (B) => { B.workspaces.pop(); B.workspace_members.splice(1, 1); B.channels.pop(); return B; }; // Ben has none of his own
const inLab = { "botdle.workspace.u-ben": "wa" };
const needsCode = () => new Error("invite_required: enter an invite code to start using Botdle");
{
  const B = world({ benIn: {} }), T = tab(B, { session: BEN, local: inLab }); await T.at("from the lab");
  gone(B, "u-ben"); T.$("ws-open").click();
  check("removed, and the members sheet is what finds out: the page goes too", await T.at("from my place") && /no longer in/.test(T.$("toast").textContent), T.d.body.textContent.slice(0, 200));
}
{
  const B = onlyIn(world({ benIn: {} })), T = tab(B, { session: BEN, local: inLab }); await T.at("from the lab");
  T.hub["/owner/bootstrap"] = needsCode; gone(B, "u-ben"); T.w.dispatchEvent(new T.w.Event("focus"));
  check("removed from the only one: it says so above the question for a code", await until(() => T.$("invite-form")) && /no longer in the workspace “Ann's lab”/.test(T.$("toast").textContent), T.$("toast").textContent);
}
{
  const B = onlyIn(world({ benIn: {} })), T = tab(B, { session: BEN, local: inLab }); await T.at("from the lab");
  let codes = 0, fails = true;
  T.hub["/owner/workspaces/own"] = needsCode; T.$("ws-open").click(); await until(() => T.$("ws-mine")); T.press("Create a workspace of your own");
  await until(() => T.$("invite-form")); T.press("Back", T.$("invite-form"));
  check("a workspace of one's own needs a code: there is a way back", !T.$("app").hidden && T.$("loading").hidden);
  T.$("ws-open").click(); await until(() => T.$("ws-mine")); T.press("Create a workspace of your own"); await until(() => T.$("invite-form") && !T.$("loading").hidden);
  T.hub["/owner/invites/redeem"] = () => ++codes > 1 ? new Error("invite_already_redeemed: once") : { status: "ok" };
  T.hub["/owner/workspaces/own"] = () => fails ? new Error("internal") : (B.workspaces.push({ id: "wn", name: "My Botdle", owner_id: "u-ben" }), B.workspace_members.push({ workspace_id: "wn", user_id: "u-ben", role: "owner" }), { workspace: { id: "wn" } });
  T.type(T.$("invite-code"), "AAAA"); T.submit(T.$("invite-form")); await until(() => T.$("invite-form").querySelector("[role=status]").textContent);
  fails = false; T.submit(T.$("invite-form"));
  check("... and when the code was taken but the rest failed, trying again doesn't use the code twice", await until(() => T.$("ws-name").textContent === "My Botdle") && codes === 1, codes);
  check("... with the language each time, also after the code", T.did("/owner/workspaces/own").length >= 3 && T.did("/owner/workspaces/own").every((b) => b.lang === "en"), JSON.stringify(T.did("/owner/workspaces/own")));
}
{
  const B = world({ benIn: { role: "admin" } }), T = tab(B, { session: BEN }); await T.at("from my place");
  T.hub["/owner/connect"] = (b) => ({ agent: { handle: b.handle, display_name: b.display_name }, connect_code: "CODE-1", expires_at: new Date(Date.now() + 1700000).toISOString() });
  T.$("add-open").click(); T.type(T.$("connect-name"), "Helper"); T.type(T.$("connect-handle"), "helper");
  for (const i of T.d.querySelectorAll("#connect-channels input")) i.checked = true;
  T.submit(T.$("connect-form")); await until(() => !T.$("connect-result").hidden);
  T.$("add-sheet").close(); T.$("ws-open").click(); await until(() => T.$("ws-mine")); T.press("Switch to “Ann's lab”"); await T.at("from the lab");
  check("a code to connect a bot stays in the workspace it is for", T.$("connect-result").hidden && !T.$("connect-cmd").textContent.includes("CODE-1"), T.$("connect-cmd").textContent);
  T.$("ws-open").click(); await until(() => T.$("ws-mine")); T.press("Switch to “Ben's place”"); await T.at("from my place");
  check("... and is there again on the way back", !T.$("connect-result").hidden && T.$("connect-cmd").textContent.includes("CODE-1"), T.$("connect-cmd").textContent);
}
{
  const B = world({ benIn: {} }), T = tab(B, { hash: "?pair=ABCD", session: BEN, local: inLab });
  T.hub["/owner/pair/lookup"] = () => ({ requested_name: "Mine", capabilities: [], expires_at: new Date().toISOString() }); T.hub["/owner/workspaces/own"] = () => ({ workspace: { id: "wb" } });
  check("a link to approve a bot, where one is only a member: it offers their own workspace", await until(() => T.$("ask").open) && /Ann's lab/.test(T.$("ask").textContent) && !T.$("add-sheet").open, T.$("ask").textContent);
  T.$("ask-yes").click();
  check("... the code comes along, and the form says which workspace", await until(() => T.pages === 2 && !T.$("pair-review").hidden) && /Ben's place/.test(T.$("pair-info").textContent), T.$("pair-info").textContent);
}
{
  const B = world({ benIn: { channels: ["c1", "c2"] } }), at = new Date().toISOString();
  B.channels[1].archived_at = at; B.channels.push({ id: "c3", workspace_id: "wa", name: "attic", archived_at: at });
  const T = tab(B, { session: ANN }); await T.at("from the lab"); T.$("ws-open").click(); await until(() => T.$("link-form"));
  check("an archived channel a member is in: shown as archived, so that it can be taken away; no other one, and none for a link",
    T.$("see-u-ben-c2")?.checked && /Archived/.test(T.$("see-u-ben-c2").closest("label").textContent) && !T.$("see-u-ben-c3") && !T.$("see-link-c2"), T.$("ws-people").textContent);
  let sets; T.hub["/owner/members/u-ben/channels"] = (b) => { sets = b.channel_ids; return {}; };
  const box = T.$("see-u-ben-c2"); if (box) { box.checked = false; box.dispatchEvent(new T.w.Event("change")); }
  check("... unticked, it is taken from them", await until(() => sets) && sets.join() === "c1", sets);
}
{
  const B = world({ benIn: {} }), T = tab(B, { session: ANN }); await T.at("from the lab");
  B.links = [{ id: "i1", role: "member", max_uses: 1, uses: 0, created_by: "u-ann", expires_at: new Date().toISOString(), status: "open", channels: [{ id: "c1", name: "general" }] }];
  T.$("ws-open").click(); await until(() => T.$("link-form"));
  let sets; T.hub["/owner/members/u-ben/channels"] = (b) => { sets = b.channel_ids; return {}; };
  B.channels.push({ id: "c3", workspace_id: "wa", name: "bens" }); B.channel_members.push({ id: "h3", workspace_id: "wa", channel_id: "c3", kind: "human", user_id: "u-ben", permission: "admin" });
  const box = T.$("see-u-ben-c2"); box.checked = true; box.dispatchEvent(new T.w.Event("change"));
  check("while it is saved, no other box can be pressed", T.$("see-u-ben-c1").closest("fieldset").disabled);
  await until(() => sets);
  check("a channel that came after the sheet was opened is not taken from the member", sets.toSorted().join() === "c1,c2,c3", sets.join());
  await until(() => T.$("see-u-ben-c2") !== box);
  T.type(T.$("link-uses"), "5"); T.$("link-form").querySelector(".picks input[value=c2]").checked = true;
  T.hub["/owner/workspace-invites/i1/revoke"] = () => { B.links[0].status = "revoked"; return {}; };
  T.press("Take back", T.$("ws-links")); await until(() => /Taken back/.test(T.$("ws-links").textContent));
  check("a link that is being filled in stays as it is when the sheet is drawn again", T.$("link-uses").value === "5" && T.$("link-form").querySelector(".picks input[value=c2]").checked);
  T.hub["/owner/workspace-invites/create"] = () => new Error("too many open invite links; take some back first"); T.submit(T.$("link-form")); await until(() => T.$("link-form").textContent.includes("Not"));
  check("too many open links: it says so in the reader's language", T.$("link-form").textContent.includes("There are too many open invite links. Take some back first"), T.$("link-form").textContent);
  let done; T.hub["/owner/workspace-invites/create"] = () => new Promise((go) => { done = () => go({ id: "i2", token: "late-tok" }); }); T.submit(T.$("link-form")); await until(() => done);
  B.links[0].status = "open"; await wait(100); renames(B, T); T.$("ws-rename").value = "Lab"; T.submit(T.$("ws-rename").closest("form")); await wait(100); done();
  check("a new link shows, also when the sheet was read again meanwhile", await until(() => T.$("link-url")?.textContent.includes("late-tok")), T.$("ws-links").textContent);
}
{
  const B = world(), T = tab(B, { hash: "#invite=tok-8", session: BEN }); invited(B, T); await until(() => T.$("join")?.querySelector("form"));
  T.press("Use another account");
  check("the wrong account: sign out, and the invite waits", await until(() => T.pages === 2 && !T.$("login").hidden) && !T.$("login-invited").hidden && !T.did(ACCEPT).length);
  T.w.localStorage.removeItem("botdle.invite"); // answered in the tab that the e-mail opened
  T.auth("SIGNED_IN", BEN);
  check("answered in another tab: not asked again", await T.at("from my place") && !T.$("join"));
}
{
  const T = tab(world({ benIn: {} }), { session: BEN }); await T.at("from my place");
  let arrive; T.insert = (t) => t === "messages" ? new Promise((go) => { arrive = (error) => go({ data: [], error }); }) : null;
  T.type(T.$("body"), "on its way"); T.submit(T.$("composer")); await until(() => arrive);
  T.$("ws-open").click(); await until(() => T.$("ws-mine")); T.press("Switch to “Ann's lab”"); await wait(300);
  check("a message is on its way: it is waited for", T.pages === 1 && /still being sent/.test(T.$("toast").textContent), T.$("toast").textContent);
  arrive({ code: "X", message: "refused" });
  check("... then the page switches", await T.at("from the lab") && T.pages === 2);
  T.$("ws-open").click(); await until(() => T.$("ws-mine")); T.press("Switch to “Ben's place”"); await T.at("from my place");
  check("... and one that did not go is in its box", T.$("body").value === "on its way", T.$("body").value);
}

// ---- the kinds of settings follow the role, without loading the page again ----
{
  const under = (T) => ["audit-open", "help-open", "look-open"].filter((id) => !T.$(id).hidden).join();
  const searched = async (T) => {
    T.$("search-open").click(); await wait();
    const found = [];
    for (const [word, id] of [["audit", "audit"], ["guide", "guide"], ["appearance", "look"]]) {
      T.type(T.$("search-text"), word); await wait(450);
      if (T.$(`hit-f-${id}`)) found.push(`${id === "guide" ? "help" : id}-open`);
    }
    T.$("search-sheet").close();
    return found.join();
  };
  const ALL = "audit-open,help-open,look-open", MEMBER = "help-open,look-open";
  const B = world({ benIn: {} }), T = tab(B, { session: BEN, local: { "botdle.workspace.u-ben": "wa" } }); await T.at("from the lab");
  const ben = B.workspace_members.find((m) => m.workspace_id === "wa" && m.user_id === "u-ben");
  check("Settings, a member: the first steps and how the page looks, also in the search panel", under(T) === MEMBER && await searched(T) === MEMBER, under(T));
  const become = async (role, want) => { ben.role = role; T.w.dispatchEvent(new T.w.Event("focus")); await until(() => under(T) === want); };
  await become("admin", ALL);
  check("... made an admin: the audit log is there at the next read, and found", under(T) === ALL && await searched(T) === ALL && T.pages === 1, `${under(T)} | ${await searched(T)}`);
  await become("member", MEMBER);
  check("... and a member again: it is gone", under(T) === MEMBER && await searched(T) === MEMBER, `${under(T)} | ${await searched(T)}`);
  T.$("ws-open").click(); await until(() => T.$("ws-mine")); T.press("Switch to “Ben's place”"); await T.at("from my place");
  check("... in their own workspace they are the owner: all three", under(T) === ALL && T.pages === 2, under(T));
  T.$("ws-open").click(); await until(() => T.$("ws-mine")); T.press("Switch to “Ann's lab”"); await T.at("from the lab");
  check("... and back in the other one, all but the audit log", under(T) === MEMBER, under(T));
}
{
  const B = world({ benIn: { role: "admin" } }), T = tab(B, { session: BEN, local: { "botdle.workspace.u-ben": "wa" } }); await T.at("from the lab");
  check("Settings, an admin of someone else's workspace: all three", !T.$("audit-open").hidden && !T.$("guide-open").hidden && !T.$("look-open").hidden);
  B.workspace_members.find((m) => m.workspace_id === "wa" && m.user_id === "u-ben").role = "member";
  T.w.dispatchEvent(new T.w.Event("focus"));
  check("... who is made a member loses the audit log", await until(() => T.$("audit-open").hidden) && !T.$("guide-open").hidden, T.$("audit-open").hidden);
}
{
  const B = world({ benIn: {} }); B.unreadable = "workspace_members";
  const T = tab(B, { session: BEN, local: { "botdle.workspace.u-ben": "wa" } }); await T.at("from the lab");
  check("Settings, the role can't be read: no audit log", T.$("audit-open").hidden && !T.$("look-open").hidden);
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
