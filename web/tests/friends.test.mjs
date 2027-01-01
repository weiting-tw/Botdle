// Inviting friends to Botdle, into an account of their own: the links in the settings, coming with one,
// signed out and signed in, and what the page says when a link doesn't work any more.
// web/app.js with a mocked Supabase, as in workspaces.test.mjs.
//   cd web/tests && npm install jsdom@25 && node friends.test.mjs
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

function tab(B, { session = null, hash = "", local = {}, rpc = {} } = {}) {
  const T = { pages: 0, calls: [], updates: [], subs: [], inserts: [], rpcs: [], mails: [], session, hub: {}, rpc };
  // As public.my_workspaces() answers; B.news: the ids with something new.
  const mine = () => { const me = T.session?.user.id, all = seen(B, me, "workspaces").map(({ id, name, owner_id }) => ({ id, name, owner_id, mine: owner_id === me, role: B.workspace_members.find((m) => m.workspace_id === id && m.user_id === me).role, created_at: "", news: !!B.news?.includes(id) })).sort((a, b) => b.mine - a.mine); return { max_owned: B.max ?? 5, owned: all.filter((w) => w.mine).length, workspaces: all }; };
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
      for (const m of ["order", "limit", "gte", "is", "lte", "gt"]) q[m] = () => q;
      q.insert = (row) => { T.inserts.push([t, row]); return T.insert?.(t, row) ?? q; };
      q.eq = (k, v) => { tests.push((r) => !(k in r) || r[k] === v); return q; };
      q.in = (k, v) => { tests.push((r) => v.includes(r[k])); return q; };
      q.update = (x) => { change = x; return q; };
      return q;
    };
    const usualRpc = (fn) => fn === "task_list" ? { data: null, error: { code: "PGRST202" } } : ({ data: fn === "audit_people" ? B.workspace_members.map((m) => ({ user_id: m.user_id, name: m.display_name ?? m.user_id.slice(2), role: m.role })) : [], error: null });
    let tell;
    const createClient = () => ({ from, removeChannel() {}, storage: { from: () => ({}) },
      channel: () => { const sub = { filters: [], heard: {}, on: (_e, c, f) => { if (c.filter) sub.filters.push(c.filter); if (c.table) sub.heard[c.table] = { filter: c.filter, f }; return sub; }, subscribe: () => sub }; T.subs.push(sub); return sub; },
      rpc: async (fn, args) => { T.rpcs.push([fn, args]); return T.rpc[fn] ? T.rpc[fn](args) : fn === "my_workspaces" ? { data: mine(), error: null } : usualRpc(fn); },
      auth: { onAuthStateChange: (f) => { tell = f; setTimeout(() => f("INITIAL_SESSION", T.session)); }, signInWithOtp: async (x) => (T.mails.push(x.email), { error: T.otp ?? null }), ...signsOut(async () => (T.auth("SIGNED_OUT", null), { error: null })) } });
    const fetch = async (address, { body } = {}) => {
      if (T.seen && String(address).endsWith("/rpc/workspace_seen")) await T.seen();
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

const LOOK = "/v1/invites/look", OPEN = "/v1/invites/open", REDEEM = "/owner/invites/redeem", MINE = "/owner/invites/mine";
const refuse = (what) => () => new Error(`${what}: refused`);
const stored = (T) => JSON.stringify([...Object.entries(T.w.localStorage), ...Object.entries(T.w.sessionStorage)]);
const box = (T) => T.$("login-friend"), says = (T) => T.$("login-msg").textContent;
const asks = async (T, email) => { T.type(T.$("email"), email); T.submit(T.$("login-form")); await wait(); };
const speak = async (T, code) => { const n = T.d.querySelector("[data-lang]"); n.value = code; n.dispatchEvent(new T.w.Event("change")); await wait(); };
// Ben has an account that an invite opened, and no workspace until it counts.
function newcomer(T, B, { opened = true, code = null } = {}) {
  const had = B.workspaces.splice(1, 1)[0], me = B.workspace_members.splice(1, 1)[0];
  let isIn = false;
  T.hub["/owner/bootstrap"] = () => isIn ? { workspace: had } : new Error("invite_required: enter an invite code to start using Botdle");
  T.hub[REDEEM] = (b) => {
    if (b.code === undefined ? !opened : b.code !== code) return b.code === undefined ? { status: "none" } : new Error("invite_invalid: no such invite code");
    isIn = true; B.workspaces.push(had); B.workspace_members.push(me); return { status: "ok", kind: "free" };
  };
}

// ---- coming with a link, signed out ----
{
  const T = tab(world(), { hash: "#code=ABCD-1" }); T.hub[LOOK] = () => ({ status: "ok", invited_by: "Ann" });
  await until(() => /Ann/.test(box(T)?.textContent));
  check("the page says who invites, and what they will see", !T.$("login").hidden && !box(T).hidden && /^Ann invited you to Botdle/.test(box(T).textContent) && /joined and connected a bot, not your email or messages/.test(box(T).textContent), box(T).textContent);
  check("the code is out of the address at once", !T.w.location.href.includes("ABCD") && !T.w.location.hash && T.did(LOOK)[0].code === "ABCD-1", T.w.location.href);
  check("nothing is opened before they ask for the mail", !T.did(OPEN).length && !T.mails.length);
  await speak(T, "zh-Hant");
  check("in the other language too", /^Ann 邀請你用 Botdle/.test(box(T).textContent), box(T).textContent);
  await speak(T, "en");
  T.hub[OPEN] = refuse("invite_email"); await asks(T, "ben@example");
  check("no email address: it says so, and no mail is asked for", /email address/.test(says(T)) && !T.mails.length, says(T));
  T.hub[OPEN] = refuse("invite_too_many: this invite code was used with 3 email addresses already"); await asks(T, "fourth@example.com");
  T.otp = { message: "Signups not allowed for otp" }; await asks(T, "fourth@example.com");
  check("too many addresses, and no account: it says so, and the link is kept", /3 email addresses/.test(says(T)) && !!T.w.localStorage.getItem("botdle.code"), says(T));
  T.hub[OPEN] = refuse("invite_full: no more accounts are opened today, try again tomorrow"); await asks(T, "fifth@example.com");
  check("no more accounts today: it says when to open the link again", /Open the invite link again tomorrow/.test(says(T)) && !!T.w.localStorage.getItem("botdle.code"), says(T));
  T.otp = null; T.mails.length = 0; await asks(T, "old@example.com");
  check("who has an account gets the mail all the same", T.mails.join() === "old@example.com" && /old@example.com/.test(says(T)), `${T.mails} ${says(T)}`);
  T.mails.length = 0;
  T.hub[OPEN] = () => ({ status: "ok" }); await asks(T, "ben@example.com");
  check("the account is opened for that address, and only then the mail is asked for", JSON.stringify(T.did(OPEN).at(-1)) === JSON.stringify({ code: "ABCD-1", email: "ben@example.com" }) && T.mails.join() === "ben@example.com" && /ben@example.com/.test(says(T)), `${T.mails} ${says(T)}`);
}
{
  const T = tab(world(), { hash: "#code=ABCD-1" }); T.hub[LOOK] = () => ({ status: "ok" }); await wait();
  check("without a name nobody is named", /^Someone invited you to Botdle/.test(box(T).textContent), box(T).textContent);
}
{
  const T = tab(world()); await wait();
  await asks(T, "ann@example.com");
  check("without a link nothing is different: no box, no question to the server, the mail", box(T).hidden && !T.calls.some(([p]) => p.startsWith("/")) && T.mails.length === 1, JSON.stringify(T.calls));
}
for (const [status, word] of [["invalid", /No such invite code/], ["revoked", /taken back/], ["expired", /has expired/], ["used_up", /If that was you, just sign in/], ["off", /can't open an account/]]) {
  const T = tab(world(), { hash: "#code=ABCD-1" }); T.hub[LOOK] = refuse(`invite_${status}`);
  await until(() => box(T).classList.contains("warn"));
  await asks(T, "ann@example.com");
  check(`a link that is ${status}: it says so, is kept nowhere, and who has an account still signs in`, word.test(box(T).textContent) && !stored(T).includes("ABCD") && !T.did(OPEN).length && T.mails.length === 1, box(T).textContent);
}
{
  const T = tab(world(), { hash: "#code=ABCD-1" }); T.hub[LOOK] = () => ({ status: "ok" }); T.hub[OPEN] = refuse("invite_used_up"); T.otp = { message: "Signups not allowed for otp" };
  await wait(); await asks(T, "ben@example.com");
  check("used up meanwhile, and no account: the reason is the link", /already used|was used/.test(says(T)) && /If that was you/.test(box(T).textContent), `${says(T)} | ${box(T).textContent}`);
}
{
  const T = tab(world(), { hash: "#code=ABCD-1" }); T.hub[LOOK] = refuse("no network"); await wait();
  check("no network: the link is kept, asking for the mail tries it", /^Someone invited you/.test(box(T).textContent) && stored(T).includes("ABCD-1"));
}

// ---- signed in ----
{
  const B = world(), T = tab(B, { session: BEN }); newcomer(T, B);
  check("on any device the account comes in without a code being typed", await T.at("from my place") && T.did(REDEEM).length === 1 && !T.$("invite-form"), JSON.stringify(T.calls.map(([p]) => p)));
}
{
  const B = world(), T = tab(B, { session: BEN, hash: "#code=ABCD-1" }); newcomer(T, B, { opened: false, code: "ABCD-1" });
  check("an account that was there before: the link they came with counts", await T.at("from my place") && T.did(REDEEM).at(-1).code === "ABCD-1" && !stored(T).includes("ABCD"));
}
{
  const B = world(), T = tab(B, { session: BEN }); newcomer(T, B, { opened: false, code: "WXYZ" });
  check("neither: they are asked for a code, and stay out", await until(() => T.$("invite-form")) && T.$("app").hidden && !T.$("invite-form").querySelector(".error").textContent);
  T.$("invite-code").value = "WXYZ"; T.submit(T.$("invite-form"));
  check("... and typing one works as before", await T.at("from my place"));
}
{
  const B = world(), T = tab(B, { session: BEN }); newcomer(T, B); T.hub[REDEEM] = refuse("invite_revoked");
  check("the invite was taken back before they signed in: it says so", await until(() => /taken back/.test(T.$("invite-form")?.textContent)) && T.$("app").hidden);
}
{
  const B = world(), T = tab(B, { session: BEN, hash: "#code=ABCD-2" }); newcomer(T, B, { opened: false, code: "ABCD-2" });
  const redeem = T.hub[REDEEM]; T.hub[REDEEM] = (b) => b.code === undefined ? refuse("invite_revoked")() : redeem(b);
  check("the old one was taken back, and they came with a new one: that counts", await T.at("from my place") && T.did(REDEEM).at(-1).code === "ABCD-2", JSON.stringify(T.did(REDEEM)));
}
{
  const T = tab(world(), { session: BEN, hash: "#code=ABCD-1" });
  check("who is in already doesn't use it up", await T.at("from my place") && /don't need this invite/.test(T.$("toast").textContent) && !T.did(REDEEM).length && !stored(T).includes("ABCD"), T.$("toast").textContent);
  T.w.location.hash = "#code=ABCD-2"; await wait();
  check("nor when it is opened in this page", /don't need this invite/.test(T.$("toast").textContent) && !T.w.location.hash.includes("ABCD") && T.pages === 1);
}

// ---- the settings ----
const opens = async (T) => { T.$("set-open").click(); T.$("friends-open").click(); await wait(); };
{
  const T = tab(world(), { session: ANN }); T.hub[MINE] = () => ({ enabled: false }); await T.at("from the lab"); await wait();
  T.$("set-open").click();
  check("switched off: there is nothing about it", T.$("friends-open").hidden);
}
{
  const T = tab(world(), { session: ANN }); T.hub[MINE] = refuse("you have no invite codes to give away"); await T.at("from the lab"); await wait();
  check("refused: the same, and the page works", T.$("friends-open").hidden && !T.$("app").hidden);
}
{
  const T = tab(world(), { session: ANN }); T.hub[MINE] = () => ({ enabled: true, left: 3, ready: false, invites: [] }); await T.at("from the lab"); await wait(); await opens(T);
  check("before their own bot has answered: what to do first, and no button", /Connect a bot of your own/.test(T.$("friends-body").textContent) && !T.$("friend-make"), T.$("friends-body").textContent);
}
{
  const it = (id, state) => ({ id, state, created_at: "2026-12-20T04:00:00Z", expires_at: state === "open" ? "2027-01-19T04:00:00Z" : undefined });
  let mine = { enabled: true, left: 1, ready: true, invites: [it("i2", "joined"), it("i1", "connected")] };
  const T = tab(world(), { session: ANN }); T.hub[MINE] = () => mine; await T.at("from the lab"); await wait(); await opens(T);
  const text = () => T.$("friends-body").textContent;
  check("how many are left, and what became of each", /Invites left: 1/.test(text()) && /Your friend joined, no bot connected yet/.test(text()) && /Your friend connected a bot/.test(text()), text());
  check("what the friend is told is said here too, and nothing of a reward or trial", /not their email or messages/.test(text()) && !/reward|trial|Pro\b|bonus/i.test(text()), text());
  T.hub[`${MINE}/create`] = () => (mine = { enabled: true, left: 0, ready: true, invites: [it("i3", "open"), ...mine.invites] }, { ...mine, code: "WXYZ-9", expires_at: "2027-01-19T04:00:00Z" });
  check("the button says what the link is for: an account of their own", T.$("friend-make").textContent === "Create a link for a friend's own account", T.$("friend-make").textContent);
  T.$("friend-make").click(); await wait();
  check("... and the button to copy it says the same kind", T.$("friend-copy").textContent === "Copy sign-up link", T.$("friend-copy")?.textContent);
  check("a new link: shown to copy, with the code after #", T.$("friend-url").textContent === "http://localhost:3000/#code=WXYZ-9" && /only once/.test(T.$("friend-made").textContent), text());
  T.$("friend-copy").dataset.same = "1"; await speak(T, "en"); T.auth("TOKEN_REFRESHED", ANN); T.tick?.(); await wait(200);
  check("the page reads again: the link and its button stay as they are", T.$("friend-copy").dataset.same === "1");
  check("none left: no button to make another", !T.$("friend-make") && /All your invites are out/.test(text()));
  T.$("set-open").click(); await opens(T);
  T.hub[`${MINE}/i3/take-back`] = () => (mine = { ...mine, left: 1, invites: mine.invites.slice(1) });
  T.press("Take back", T.$("friends-list")); await wait();
  check("taking one back is asked first", T.$("ask").open && !T.did(`${MINE}/i3/take-back`).length);
  T.$("ask-yes").click(); await wait();
  check("then it is gone, and can be made again", !T.$("friend-made") && !!T.$("friend-make") && !/Not used yet/.test(text()), text());
  T.hub[`${MINE}/create`] = refuse("invite_too_many: you made 10 invite codes in 30 days, wait before you make another");
  T.$("friend-make").click(); await wait();
  check("refused: why", /at most 10 invites in 30 days/.test(text()) && !T.$("friend-make").disabled, text());
  await speak(T, "zh-Hant");
  check("in the other language", /邀請朋友|你的邀請/.test(text()) && /朋友接上 bot 了/.test(text()), text());
}

console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
